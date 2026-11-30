"""Run dev.ps1 against process/HTTP stubs, never the local .env or services."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
POWERSHELL = shutil.which("powershell") or shutil.which("pwsh")

HARNESS = r'''
param([string]$Launcher, [string]$Mode, [string]$ScenarioArgs)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$global:DevHarnessMode = $Mode
$global:DevHarnessStarted = New-Object System.Collections.ArrayList
$global:DevHarnessStopped = New-Object System.Collections.ArrayList
$global:DevHarnessRequests = New-Object System.Collections.ArrayList
$global:DevHarnessBackendChecks = 0
$global:DevHarnessSwaggerChecks = 0
$global:DevHarnessSleeps = 0
function Get-Command {
    [CmdletBinding()]
    param([string]$Name)
    if ($Name -eq 'node' -and $global:DevHarnessMode -eq 'missing-node') { return }
    if ($Name -in @('air', 'node')) { return [pscustomobject]@{ Name = $Name } }
    throw "Unexpected command lookup: $Name"
}
function Get-Process {
    [CmdletBinding()]
    param([string]$Name)
    if ($Name -ne 'app') { throw "Unexpected process lookup: $Name" }
}
function Stop-Process {
    [CmdletBinding()]
    param([int[]]$Id, [switch]$Force)
    process { foreach ($item in $Id) { [void]$global:DevHarnessStopped.Add($item) } }
}
function Start-Process {
    [CmdletBinding()]
    param([string]$FilePath, [string[]]$ArgumentList, [string]$WorkingDirectory,
          [string]$WindowStyle, [string]$RedirectStandardOutput,
          [string]$RedirectStandardError, [switch]$PassThru)
    $kind = 'air'
    if ($FilePath -eq 'node') {
        if ($ArgumentList[0] -like '*server.js*') { $kind = 'swagger' }
        elseif ($ArgumentList[0] -like '*vite.js*') { $kind = 'frontend' }
        else { throw "Unexpected Node arguments" }
    } elseif ($FilePath -ne 'powershell') { throw "Unexpected process: $FilePath" }
    $id = 100 + $global:DevHarnessStarted.Count
    [void]$global:DevHarnessStarted.Add([pscustomobject]@{
        Id = $id; Kind = $kind; Arguments = $ArgumentList; Directory = $WorkingDirectory
        Window = $WindowStyle; Output = $RedirectStandardOutput; Error = $RedirectStandardError
    })
    $process = [pscustomobject]@{ Id = $id; Kind = $kind; ExitCode = 1 }
    if ($kind -eq 'air' -and $global:DevHarnessStarted.Count -eq 1) {
        $process | Add-Member ScriptProperty HasExited {
            $global:DevHarnessBackendChecks++
            return $global:DevHarnessBackendChecks -ge 3
        }
    } elseif ($kind -eq 'swagger') {
        if ($global:DevHarnessMode -notin @('early-exit', 'unready', 'foreign-http')) {
            Set-Content -LiteralPath $RedirectStandardOutput -Value "Swagger UI: http://127.0.0.1:$($ArgumentList[1])"
        }
        $process | Add-Member ScriptProperty HasExited {
            $global:DevHarnessSwaggerChecks++
            if ($global:DevHarnessMode -eq 'early-exit') { return $true }
            return $global:DevHarnessMode -eq 'runtime-exit' -and $global:DevHarnessSwaggerChecks -ge 3
        }
    } else { $process | Add-Member NoteProperty HasExited $false }
    return $process
}
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [switch]$UseBasicParsing, [int]$TimeoutSec)
    [void]$global:DevHarnessRequests.Add($Uri)
    if ($global:DevHarnessMode -eq 'http-error') { throw 'HTTP probe failed' }
    return [pscustomobject]@{ StatusCode = 200 }
}
function Start-Sleep {
    param([int]$Milliseconds)
    $global:DevHarnessSleeps++
    if ($global:DevHarnessMode -eq 'interrupt' -and $Milliseconds -eq 500) { throw 'simulated interrupt' }
}
$failure = ''
try {
    $launchParams = @{ SkipDatabases = $true }
    if ($ScenarioArgs) {
        $values = $ScenarioArgs.Split('|')
        for ($index = 0; $index -lt $values.Length; $index++) {
            $name = $values[$index].TrimStart('-')
            if ($name -eq 'SwaggerPort') {
                $index++
                $launchParams[$name] = $values[$index]
            } else { $launchParams[$name] = $true }
        }
    }
    & $Launcher @launchParams
} catch { $failure = $_.Exception.Message }
$result = [pscustomobject]@{
    Failure = $failure; Started = @($global:DevHarnessStarted); Stopped = @($global:DevHarnessStopped)
    Requests = @($global:DevHarnessRequests); Sleeps = $global:DevHarnessSleeps
}
Write-Output ('HARNESS_RESULT:' + ($result | ConvertTo-Json -Depth 5 -Compress))
'''


@unittest.skipUnless(POWERSHELL, "PowerShell is required for the isolated launcher harness")
class DevSwaggerTests(unittest.TestCase):
    def run_launcher(self, mode="normal", args=(), missing=()):
        with tempfile.TemporaryDirectory(prefix="todo-dev-launcher-") as directory:
            root = Path(directory)
            shutil.copyfile(ROOT / "dev.ps1", root / "dev.ps1")
            # Fake, empty configuration; the launcher only checks its existence.
            (root / ".env").write_text("", encoding="utf-8")
            files = ["frontend/node_modules/vite/bin/vite.js", "docs/server.js"]
            files += [f"docs/node_modules/{name}/package.json" for name in ("express", "swagger-ui-express", "yamljs")]
            for name in files:
                if name in missing:
                    continue
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("{}", encoding="utf-8")
            harness = root / "harness.ps1"
            harness.write_text(HARNESS, encoding="utf-8-sig")
            command = [POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                       "-File", str(harness), "-Launcher", str(root / "dev.ps1"), "-Mode", mode]
            if args:
                command += ["-ScenarioArgs", "|".join(args)]
            result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
            marker = next((line for line in result.stdout.splitlines() if line.startswith("HARNESS_RESULT:")), None)
            self.assertIsNotNone(marker, result.stdout + result.stderr)
            value = json.loads(marker.removeprefix("HARNESS_RESULT:"))
            value["Output"] = result.stdout
            return value

    def assert_cleaned(self, value):
        live = [item["Id"] for item in value["Started"] if item["Kind"] != "swagger" or "завершился" not in value["Failure"]]
        self.assertTrue(set(live).issubset(value["Stopped"]), value)
        self.assertTrue(set(value["Stopped"]).issubset(item["Id"] for item in value["Started"]), value)

    def test_default_launch_is_hidden_direct_node_with_logs_and_readiness(self):
        value = self.run_launcher()
        self.assertEqual(value["Failure"], "")
        self.assertEqual([item["Kind"] for item in value["Started"]], ["air", "air", "air", "frontend", "swagger"])
        swagger = value["Started"][-1]
        self.assertEqual(swagger["Arguments"][-1], "8085")
        self.assertTrue(swagger["Arguments"][0].endswith('server.js"'))
        self.assertEqual(swagger["Window"], "Hidden")
        self.assertTrue(swagger["Output"].replace("\\", "/").endswith("tmp/swagger/swagger.log"))
        self.assertTrue(swagger["Error"].replace("\\", "/").endswith("tmp/swagger/swagger-error.log"))
        self.assertEqual(value["Requests"], ["http://127.0.0.1:8085"])
        self.assertIn("Swagger: http://127.0.0.1:8085", value["Output"])
        self.assert_cleaned(value)

    def test_skip_frontend_keeps_swagger_and_custom_port(self):
        value = self.run_launcher(args=("-SkipFrontend", "-SwaggerPort", "18765"))
        self.assertEqual(value["Failure"], "")
        self.assertEqual([item["Kind"] for item in value["Started"]], ["air", "air", "air", "swagger"])
        self.assertEqual(value["Started"][-1]["Arguments"][-1], "18765")
        self.assertEqual(value["Requests"], ["http://127.0.0.1:18765"])
        self.assert_cleaned(value)

    def test_skip_swagger_keeps_frontend(self):
        value = self.run_launcher(args=("-SkipSwagger",), missing=("docs/node_modules/express/package.json",))
        self.assertEqual(value["Failure"], "")
        self.assertEqual([item["Kind"] for item in value["Started"]], ["air", "air", "air", "frontend"])
        self.assertEqual(value["Requests"], [])
        self.assert_cleaned(value)

    def test_skip_both_does_not_require_node(self):
        value = self.run_launcher(mode="missing-node", args=("-SkipFrontend", "-SkipSwagger"))
        self.assertEqual(value["Failure"], "")
        self.assertEqual(len(value["Started"]), 3)
        self.assert_cleaned(value)

    def test_missing_node_fails_before_any_services_start(self):
        value = self.run_launcher(mode="missing-node", args=("-SkipFrontend",))
        self.assertIn("Node.js", value["Failure"])
        self.assertEqual(value["Started"], [])

    def test_missing_docs_dependencies_fail_before_any_services_start(self):
        value = self.run_launcher(missing=("docs/node_modules/swagger-ui-express/package.json",))
        self.assertIn("npm --prefix docs ci", value["Failure"])
        self.assertEqual(value["Started"], [])

    def test_invalid_port_fails_before_any_services_start(self):
        for port in ("0", "65536", "invalid"):
            with self.subTest(port=port):
                value = self.run_launcher(args=("-SwaggerPort", port))
                self.assertTrue(value["Failure"])
                self.assertEqual(value["Started"], [])

    def test_early_exit_cleans_other_services_without_false_success_or_fallback(self):
        value = self.run_launcher(mode="early-exit", args=("-SwaggerPort", "18765"))
        self.assertIn("Swagger завершился", value["Failure"])
        self.assertIn("18765", value["Failure"])
        self.assertNotIn("Swagger: http://", value["Output"])
        self.assertEqual(len([item for item in value["Started"] if item["Kind"] == "swagger"]), 1)
        self.assert_cleaned(value)

    def test_runtime_exit_cleans_other_services(self):
        value = self.run_launcher(mode="runtime-exit")
        self.assertIn("Swagger завершился", value["Failure"])
        self.assertIn("Swagger: http://", value["Output"])
        self.assert_cleaned(value)

    def test_readiness_requires_our_child_log_and_successful_http(self):
        for mode in ("unready", "foreign-http", "http-error"):
            with self.subTest(mode=mode):
                value = self.run_launcher(mode=mode)
                self.assertIn("не стал доступен", value["Failure"])
                self.assertNotIn("Swagger: http://", value["Output"])
                if mode != "http-error":
                    self.assertEqual(value["Requests"], [])
                self.assert_cleaned(value)

    def test_interrupt_cleans_swagger_frontend_and_air(self):
        value = self.run_launcher(mode="interrupt")
        self.assertEqual(value["Failure"], "simulated interrupt")
        self.assert_cleaned(value)

    def test_launcher_keeps_utf8_bom_for_windows_powershell(self):
        self.assertTrue((ROOT / "dev.ps1").read_bytes().startswith(b"\xef\xbb\xbf"))


if __name__ == "__main__":
    unittest.main()
