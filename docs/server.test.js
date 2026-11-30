const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const spec = 'openapi: 3.0.3\ninfo: {title: Test, version: 1.0.0}\npaths: {}\n';

async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'todo-swagger-'));
    await fs.copyFile(path.join(__dirname, 'server.js'), path.join(dir, 'server.js'));
    await fs.writeFile(path.join(dir, 'openapi.yaml'), spec);
    const children = [];
    t.after(async () => {
        for (const run of children) {
            if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill();
            await run.exited;
        }
        await fs.rm(dir, { recursive: true, force: true });
    });
    return {
        dir,
        launch(args) {
            const child = spawn(process.execPath, [path.join(dir, 'server.js'), ...args], {
                cwd: dir,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, NODE_PATH: path.join(__dirname, 'node_modules') },
            });
            const run = { child, stdout: '', stderr: '' };
            child.stdout.on('data', (chunk) => { run.stdout += chunk; });
            child.stderr.on('data', (chunk) => { run.stderr += chunk; });
            run.exited = new Promise((resolve, reject) => {
                child.once('error', reject);
                child.once('close', (code, signal) => resolve({ code, signal }));
            });
            children.push(run);
            return run;
        },
    };
}

async function reservePort(t) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return server;
}

async function ready(run) {
    for (let i = 0; i < 200; i++) {
        if (run.stdout.includes('Swagger UI: http://127.0.0.1:')) return;
        assert.equal(run.child.exitCode, null, run.stderr);
        await delay(25);
    }
    assert.fail(`Swagger did not start: ${run.stderr}`);
}

test('serves UI, assets and fresh raw YAML; selects local servers without a validator', { timeout: 15000 }, async (t) => {
    const setup = await fixture(t);
    const reserved = await reservePort(t);
    const port = reserved.address().port;
    await new Promise((resolve) => reserved.close(resolve));
    const run = setup.launch([String(port)]);
    await ready(run);
    const base = `http://127.0.0.1:${port}`;
    assert.equal(run.stderr, '');
    assert.match(run.stdout, new RegExp(`:${port}\\b`));
    const html = await fetch(base);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /swagger-ui-bundle\.js/);
    const css = await fetch(`${base}/swagger-ui.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.match(await css.text(), /swagger-ui/);
    const yaml = await fetch(`${base}/openapi.yaml`);
    assert.equal(yaml.status, 200);
    assert.match(yaml.headers.get('content-type'), /application\/yaml/);
    assert.equal(yaml.headers.get('cache-control'), 'no-store');
    assert.equal(await yaml.text(), spec);
    const edited = spec.replace('1.0.0', '1.0.1');
    await fs.writeFile(path.join(setup.dir, 'openapi.yaml'), edited);
    assert.equal(await (await fetch(`${base}/openapi.yaml`)).text(), edited);

    const init = await (await fetch(`${base}/swagger-ui-init.js`)).text();
    let options;
    const selected = [];
    const bundle = (value) => {
        options = value;
        return { oas3Actions: { setSelectedServer: (...args) => selected.push(args) } };
    };
    bundle.presets = { apis: {} };
    bundle.plugins = { DownloadUrl: {} };
    const context = { window: { location: { search: '', origin: base } }, SwaggerUIBundle: bundle, SwaggerUIStandalonePreset: {} };
    vm.runInNewContext(init, context);
    context.window.onload();
    assert.equal(options.url, '/openapi.yaml');
    assert.equal(options.spec, undefined);
    assert.equal(options.validatorUrl, null);
    options.onComplete();
    assert.deepEqual(selected, [['http://localhost:8082/api/v1'], ['http://localhost:8082', '/ping:get']]);
});

test('an occupied port fails without a success message or fallback', { timeout: 10000 }, async (t) => {
    const setup = await fixture(t);
    const reserved = await reservePort(t);
    const run = setup.launch([String(reserved.address().port)]);
    assert.equal((await run.exited).code, 1);
    assert.match(run.stderr, /EADDRINUSE/);
    assert.equal(run.stdout, '');
});

test('invalid CLI ports and malformed YAML fail before listening', { timeout: 15000 }, async (t) => {
    const setup = await fixture(t);
    for (const args of [['0'], ['65536'], ['abc'], ['8085x'], ['-1'], ['1.5'], ['8085', 'extra']]) {
        const run = setup.launch(args);
        assert.equal((await run.exited).code, 1, args.join(' '));
        assert.match(run.stderr, /Invalid port/);
        assert.equal(run.stdout, '');
    }
    await fs.writeFile(path.join(setup.dir, 'openapi.yaml'), 'openapi: [broken');
    const run = setup.launch(['8085']);
    assert.equal((await run.exited).code, 1);
    assert.match(run.stderr, /Swagger UI failed:/);
    assert.equal(run.stdout, '');
});
