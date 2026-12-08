// Test double for the host-provided SDK. Tests read and reset `host`.
export const host = {
  toasts: [] as { message: string; type?: string }[],
  chats: [] as { agent: string; message: string }[],
  toolCalls: [] as { agent: string; tool: string; args: unknown }[],
  callTool: async (_agent: string, _tool: string, _args: unknown): Promise<unknown> => {
    throw new Error('callTool not stubbed');
  },
};

export function callTool(agent: string, tool: string, args?: unknown) {
  // The real SDK passes the slug through agentId(), which refuses a qualified `plugin:agent`.
  if (agent.includes(':')) return Promise.reject(new Error(`Agent id must be clean: ${agent}`));
  host.toolCalls.push({ agent, tool, args });
  return host.callTool(agent, tool, args);
}
export const useApiBase = () => ({ apiBase: 'http://station.test/api' });
export const useSendToChat = (agent: string) => (message: string) => {
  host.chats.push({ agent, message });
};
export const useToast = () => ({
  showToast: (options: { message: string; type?: string }) => {
    host.toasts.push(options);
  },
});
