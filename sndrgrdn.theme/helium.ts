import { Effect, Schema, Scope, Stream, host as lifted } from "gary:effect";

type HeliumTheme = { files: Record<string, string>; palette: Record<string, string> };
type HeliumStatus = { helper: "current" | "missing" | "outdated"; ready: boolean; sudoers: boolean };

export class HeliumError extends Schema.TaggedError<HeliumError>()("HeliumError", { message: Schema.String }) {}

const { exec, log, readFile } = lifted;

const bundle = "net.imput.helium";
const helper = "/Library/PrivilegedHelperTools/com.sndrgrdn.gary.helium";
const sudoers = "/etc/sudoers.d/gary-helium";
const isHex = (value: string) => /^#[0-9a-fA-F]{6}$/.test(value);

function read(path: string): string | null {
  try {
    return host.readFile(path);
  } catch {
    return null;
  }
}

function hasSudoers() {
  try {
    return host.list("/etc/sudoers.d").some((entry) => entry.name === "gary-helium");
  } catch {
    return false;
  }
}

function jxa(script: string) {
  return exec(["/usr/bin/osascript", "-l", "JavaScript", "-e", script]);
}

function adminShell(script: string) {
  const source = `ObjC.import("Foundation");
const app = Application.currentApplication();
app.includeStandardAdditions = true;
app.doShellScript(${JSON.stringify(script)}, { administratorPrivileges: true });`;
  return lifted.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", source]).pipe(
    Stream.runDrain,
    Effect.catchTag("HostError", (error) => {
      const message = /User canceled|-128/.test(error.message) ? "Canceled, so the Helium helper was not changed" : error.message;
      return Effect.fail(new HeliumError({ message }));
    }),
  );
}

function heliumStatus() {
  const bundled = read("helium-helper.sh");
  const installed = read(helper);
  return Effect.map(exec(["/usr/bin/sudo", "-n", helper]), (probe) => ({
    helper: installed === null ? "missing" as const : installed === bundled ? "current" as const : "outdated" as const,
    ready: hasSudoers() && installed !== null && installed === bundled && probe.status === 64,
    sudoers: hasSudoers(),
  }));
}

function heliumReport(status: HeliumStatus): HeliumStatus & { message: string } {
  const setup = "gary call sndrgrdn.theme helium setup";
  if (status.ready) return { ...status, message: "Helium is set up." };
  if (status.helper === "outdated") return { ...status, message: `Run \`${setup}\` to update the Helium helper.` };
  if (status.helper === "missing" || !status.sudoers) return { ...status, message: `Run \`${setup}\` to let the theme colour Helium.` };
  return { ...status, message: `Run \`${setup}\` to repair the Helium helper.` };
}

const heliumSetup = Effect.fn("Helium.setup")(function* () {
  const text = read("helium-helper.sh");
  if (text === null) return yield* new HeliumError({ message: "The plugin is missing helium-helper.sh" });
  const user = (yield* exec(["/usr/bin/id", "-un"])).stdout.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(user)) return yield* new HeliumError({ message: `Cannot set up the Helium helper for the user "${user}"` });
  yield* adminShell([
    "set -eu",
    'dir=$(/usr/bin/mktemp -d /tmp/gary-helium.XXXXXX)',
    'trap \'/bin/rm -rf "$dir"\' EXIT',
    'cat > "$dir/helper" <<\'GARY_HELIUM_HELPER\'',
    text.trimEnd(),
    "GARY_HELIUM_HELPER",
    'cat > "$dir/sudoers" <<\'GARY_HELIUM_SUDOERS\'',
    `${user} ALL=(root) NOPASSWD: ${helper}`,
    "GARY_HELIUM_SUDOERS",
    '/usr/sbin/visudo -cqf "$dir/sudoers"',
    "/usr/bin/install -d -m 755 -o root -g wheel /Library/PrivilegedHelperTools",
    `/usr/bin/install -m 755 -o root -g wheel "$dir/helper" '${helper}'`,
    `/usr/bin/install -m 440 -o root -g wheel "$dir/sudoers" '${sudoers}'`,
  ].join("\n"));
});

const heliumRemove = Effect.fn("Helium.remove")(function* () {
  const user = (yield* exec(["/usr/bin/id", "-un"])).stdout.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(user)) return yield* new HeliumError({ message: `Cannot remove the Helium helper for the user "${user}"` });
  yield* adminShell([
    "set -eu",
    `if [ -x '${helper}' ]; then SUDO_USER='${user}' '${helper}' --remove || true; fi`,
    `/bin/rm -f '${helper}' '${sudoers}'`,
    `/bin/rm -f '/Library/Managed Preferences/${user}/net.imput.helium.plist'`,
    `/bin/rmdir '/Library/Managed Preferences/${user}' 2>/dev/null || true`,
  ].join("\n"));
});

type HeliumOperation =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Running"; readonly word: "setup" | "remove" };

let operation: HeliumOperation = { _tag: "Idle" };

export const heliumCommand = Effect.fn("Helium.command")(function* (word: string, lifetime: Scope.Scope) {
  if (word !== "status" && word !== "setup" && word !== "remove") return { message: "usage: helium [status | setup | remove]" };
  if (word === "status") return heliumReport(yield* heliumStatus());
  if (operation._tag === "Running") return { message: "Helium is already changing. Approve the password prompt." };
  operation = { _tag: "Running", word };
  yield* Effect.asVoid(Effect.forkIn((word === "setup" ? heliumSetup() : heliumRemove()).pipe(
    Effect.tap(() => Effect.flatMap(heliumStatus(), (status) => log(`helium ${word}: ${heliumReport(status).message}`))),
    Effect.catch((error) => log(`helium ${word} failed: ${error.message}`)),
    Effect.ensuring(Effect.sync(() => { operation = { _tag: "Idle" }; })),
  ), lifetime));
  return { message: `Approve the password prompt to ${word === "setup" ? "install" : "remove"} the Helium helper.` };
});

function heliumColor(theme: HeliumTheme) {
  const file = theme.files["chromium.theme"] ? read(theme.files["chromium.theme"]) : null;
  if (file != null) {
    const channels = file.split(",").map((each) => each.trim());
    if (channels.length === 3 && channels.every((each) => /^[+-]?\d+$/.test(each))) {
      return "#" + channels.map((each) => (Number(each) >>> 0).toString(16).padStart(2, "0")).join("");
    }
  }
  const background = theme.palette.background;
  return background && isHex(background) ? background.toLowerCase() : "#1c2027";
}

export const heliumTarget = {
  name: "Helium",
  installed: Effect.map(
    jxa(`ObjC.import("AppKit"); var url = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier("${bundle}"); url.isNil() ? "" : url.path.js`),
    (found) => found.status === 0 && found.stdout.trim() !== "",
  ),
  apply: Effect.fn("Helium.apply")(function* (applied: { theme: HeliumTheme }) {
    const installed = read(helper);
    if (!hasSudoers() || installed === null) {
      return yield* new HeliumError({ message: "Run gary call sndrgrdn.theme helium setup to let the theme colour Helium" });
    }
    if (installed !== (yield* readFile("helium-helper.sh"))) {
      return yield* new HeliumError({ message: "Run gary call sndrgrdn.theme helium setup to update the Helium helper" });
    }
    const write = yield* exec(["/usr/bin/sudo", "-n", helper, heliumColor(applied.theme)]);
    if (write.status !== 0) {
      const output = (write.stdout + write.stderr).trim();
      return yield* new HeliumError({ message: `sudo -n ${helper} exited ${write.status}: ${output}` });
    }
    const running = yield* jxa(`ObjC.import("AppKit");
        ObjC.bindFunction("_CFPreferencesManagementStatusChangedForDomains", ["void", ["id"]]);
        $._CFPreferencesManagementStatusChangedForDomains($(["${bundle}"]));
        var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("${bundle}"), out = [];
        for (var i = 0; i < apps.count; i++) { var url = apps.objectAtIndex(i).executableURL; if (!url.isNil()) out.push(url.path.js); }
        out.join("\\n")`);
    for (const executable of running.stdout.split("\n").filter(Boolean)) {
      yield* Effect.ignore(exec([executable, "--refresh-platform-policy", "--no-startup-window"]));
    }
  }),
};
