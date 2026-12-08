// The Station host provides @kontourai/station-sdk at runtime (a shared external).
// Only the members this plugin uses are declared, from SDK 0.8.
export function callTool(agentSlug: string, toolName: string, toolArgs?: unknown): Promise<any>;
export function useApiBase(): { apiBase: string };
export function useSendToChat(agent: string): (message: string) => void;
export function useToast(): {
  showToast: (options: { message: string; type?: 'success' | 'error' | 'info' | 'warning' } | string, type?: string) => string | void;
};
