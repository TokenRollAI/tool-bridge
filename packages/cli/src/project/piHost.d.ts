// Pi resolves this optional peer from the host's own extension loader. Keep its
// runtime, including the local tool implementations, out of the CLI bundle.
declare module '@earendil-works/pi-coding-agent' {
  interface NativeTool {
    name: string
    parameters: unknown
    prepareArguments?: (input: unknown) => unknown
  }

  export function createReadTool(cwd: string): NativeTool
  export function createEditTool(cwd: string): NativeTool
  export function createGrepTool(cwd: string): NativeTool
  export function createLsTool(cwd: string): NativeTool
  export function createBashTool(cwd: string): NativeTool
  export function createWriteTool(cwd: string): NativeTool
  export function createFindTool(cwd: string): NativeTool
  export function createPowerShellTool(cwd: string): NativeTool
  export function truncateHead(text: string): {
    content: string
    firstLineExceedsLimit: boolean
    outputLines: number
    truncated: boolean
  }
  export function truncateTail(text: string): { content: string, truncated: boolean }
}
