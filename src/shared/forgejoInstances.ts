/**
 * The Forgejo servers the person declared (`docs/forge.md`, "Forgejo"). An
 * instance is its exact scheme, host and port: the same host on another
 * port, or over another scheme, is another instance. Nothing here guesses a
 * Forgejo server from its name; a host no line declares stays a plain Git
 * host.
 *
 * The core reads the declaration once at start and installs it
 * (`installForgejoInstances`), as it does its reading of the SSH config, so
 * every reading of an address in that process agrees. The window and a
 * computer that runs work install none, and read such a host as a plain one.
 *
 * Pure: nothing here reads a file, git, the network or a token.
 */

export type ForgejoInstance = {
  /** The instance itself, as its line names it: `https://git.example.com:8443`. */
  base: string;
  /** Its host with any port the line names, which is how the app names the instance. */
  host: string;
  /** Why nothing may be asked of it: the declaration cannot be trusted. */
  problem?: string;
};

/** What the person's declaration says, or why it cannot be used. */
export type ForgejoDeclaration =
  | { instances: readonly ForgejoInstance[] }
  | {
      problem: string;
      /** The declaration's words, where they could be read: a host they name is not a plain one. */
      text?: string;
    };

let installed: ForgejoDeclaration = { instances: [] };

/** The declaration every later reading in this process uses; undefined removes it. */
export function installForgejoInstances(declaration: ForgejoDeclaration | undefined): void {
  installed = declaration ?? { instances: [] };
}

/**
 * The declared instance a web address is on, or undefined for a plain host.
 * A declaration with a problem matches nothing as declared, so an address it
 * may have meant is answered with that problem instead of as a plain host: a
 * plain host puts work in with no checks read.
 */
export function forgejoInstanceAt(address: string): ForgejoInstance | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.host) return undefined;
  const base = `${url.protocol}//${url.host}`;
  if ("instances" in installed) return installed.instances.find((entry) => entry.base === base);
  return installed.text === undefined || installed.text.toLowerCase().includes(url.hostname)
    ? { base, host: url.host, problem: installed.problem }
    : undefined;
}

/**
 * The instance a host's name with any port is: a name is declared over one
 * scheme only. One that no line declares any more carries that as its problem.
 */
export function forgejoInstanceOf(host: string): ForgejoInstance {
  const declared =
    "instances" in installed ? installed.instances.find((entry) => entry.host === host) : undefined;
  return (
    declared ?? {
      base: `https://${host}`,
      host,
      // i18n-exempt: the end of a forge refusal, which is served in English as every forge's is
      problem: "problem" in installed ? installed.problem : `No line declares ${host}`,
    }
  );
}

/** Where a host's pages are: a declared instance's own address, and `https` on every other host. */
export function hostPage(host: string): string {
  return forgejoInstanceOf(host).base;
}
