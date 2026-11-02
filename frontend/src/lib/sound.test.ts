import { describe, expect, it, vi } from "vitest";
import { playSecretSound, secretSoundKey } from "./sound";

describe("secret sound", () => {
  it("plays only for the enabled account when sound is on", () => {
    const play = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("Audio", vi.fn(function () { return { play }; }));
    playSecretSound(1);
    localStorage.setItem(secretSoundKey(1), "1");
    playSecretSound(2);
    localStorage.setItem("sound_enabled", "0");
    playSecretSound(1);
    expect(play).not.toHaveBeenCalled();
    localStorage.setItem("sound_enabled", "1");
    playSecretSound(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("ignores blocked playback", async () => {
    vi.stubGlobal("Audio", vi.fn(function () { return { play: () => Promise.reject(new Error("blocked")) }; }));
    localStorage.setItem(secretSoundKey(1), "1");
    expect(() => playSecretSound(1)).not.toThrow();
    await Promise.resolve();
  });
});
