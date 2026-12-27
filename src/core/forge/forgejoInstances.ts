import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { kindByName } from "@shared/forge";
import type { ForgejoDeclaration, ForgejoInstance } from "@shared/forgejoInstances";

/**
 * The person's declaration of their Forgejo servers (`docs/forge.md`,
 * "Forgejo"): a file beside the app's data with one instance on each line,
 * exactly as its web address starts. The person writes it; the app only
 * reads it, once at each start. It names servers and never holds a token.
 *
 * The whole file is checked before any line counts, so a mistake in one line
 * cannot leave another line's instance quietly declared: a declaration with
 * a mistake matches nothing, and each project it may mean says which line to
 * correct (`forgejoInstanceAt`).
 */

/** Far more than any person's list of servers; a longer file is not one. */
const MAX_BYTES = 64 * 1024;

const DEFAULT_PORT = { http: "80", https: "443" } as const;

/** `scheme://host` or `scheme://host:port`, and nothing after it. */
const INSTANCE = /^(https?):\/\/([a-z0-9.-]+)(?::([0-9]+))?$/;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The hosts forgejo-axi reaches over plain http; it refuses every other one. */
function isLoopback(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** The instance a line names; its error says what is wrong with the line. */
function instanceOf(line: string): ForgejoInstance {
  const parts = INSTANCE.exec(line);
  if (!parts)
    throw new Error(
      "write only the server's address in lower case, such as https://git.example.com or https://git.example.com:8443, with nothing before or after it",
    );
  const scheme = parts[1] as keyof typeof DEFAULT_PORT;
  const host = parts[2] as string;
  const port = parts[3];
  if (host.length > 253 || !host.split(".").every((label) => LABEL.test(label)))
    throw new Error(`${host} is not a host name`);
  if (port !== undefined) {
    if (port.startsWith("0") || port.length > 5 || Number(port) > 65_535)
      throw new Error(`${port} is not a port`);
    if (port === DEFAULT_PORT[scheme])
      throw new Error(`leave out :${port}, which ${scheme} already means`);
  }
  if (kindByName(host)) throw new Error(`${host} is not a Forgejo server`);
  if (scheme === "http" && !isLoopback(host))
    throw new Error("use https, because forgejo-axi refuses plain http to another computer");
  const authority = port === undefined ? host : `${host}:${port}`;
  return { base: `${scheme}://${authority}`, host: authority };
}

/** What the declaration's words say: its instances, or the first line that is wrong. */
export function parseForgejoInstances(text: string, file: string): ForgejoDeclaration {
  const instances: ForgejoInstance[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    try {
      if (line.includes("\0")) throw new Error("the line holds a NUL byte");
      if (/^\s*(?:#.*)?$/.test(line)) continue;
      const instance = instanceOf(line);
      // One host and port answer over one scheme: the token's name holds no scheme.
      const twin = instances.find((entry) => entry.host === instance.host);
      if (twin && twin.base !== instance.base)
        throw new Error(`${instance.host} is already declared as ${twin.base}`);
      if (!twin) instances.push(instance);
    } catch (wrong) {
      return { problem: `${file}:${index + 1}: ${(wrong as Error).message}`, text };
    }
  }
  return { instances };
}

/** The declaration as the file has it now; a file that is not there declares nothing. */
export function readForgejoInstances(file: string): ForgejoDeclaration {
  let descriptor: number | undefined;
  try {
    if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return { instances: [] };
    // Never through a link, and never waiting on a pipe: only a plain file is a declaration.
    descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const found = fstatSync(descriptor);
    // i18n-exempt: the end of a forge refusal, which is served in English as every forge's is
    if (!found.isFile()) return { problem: `${file} is not a plain file` };
    // i18n-exempt: the end of a forge refusal, which is served in English as every forge's is
    if (found.size > MAX_BYTES) return { problem: `${file} is too large to be a list of servers` };
    return parseForgejoInstances(readFileSync(descriptor, "utf8"), file);
  } catch (caught) {
    const code = (caught as NodeJS.ErrnoException).code;
    // i18n-exempt: the end of a forge refusal, which is served in English as every forge's is
    return {
      problem:
        code === "ELOOP" ? `${file} is a link, not a plain file` : `${file} could not be read`,
    };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
