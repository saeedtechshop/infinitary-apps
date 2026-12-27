/** The Node major the project's own packages are built with. */
export const NODE_MAJOR: number;
export type NeededTools = { node: number; pnpm: string; go: string };
/** What each tool printed about its version; null where it is not installed. */
export type FoundTools = { node: string; pnpm: string | null; go: string | null };
export type MadeBundle = {
  identifier: string | null;
  name: string | null;
  displayName: string | null;
  version: string | null;
  packageJson: Record<string, unknown>;
};
export function neededTools(root: string): NeededTools;
export function toolOutput(root: string, command: string, args: string[]): string | null;
export function toolProblems(needed: NeededTools, found: FoundTools): string[];
export function releaseVersion(root: string): string;
export function packageSteps(packageMac: string, version: string): string[];
export function readBundle(app: string): MadeBundle;
export function bundleProblems(bundle: MadeBundle, version: string): Promise<string[]>;
