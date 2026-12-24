export const COLLECTIONS = {
  WORKSPACE_MEMBERS: 'workspace_members',
  WORKSPACE_INVITATIONS: 'workspace_invitations',
  WORKSPACES: 'workspaces',
  TRANSACTIONS: 'transactions',
  ASSETS: 'assets',
  ASSET_VALUES: 'asset_values',
  CATEGORIES: 'categories',
  IMPORTS: 'imports',
  MONTHLY_SNAPSHOTS: 'monthly_snapshots',
  MONTHLY_CLOSES: 'monthly_closes',
  CASH_LOGS: 'cash_logs',
  TRANSFER_PAIRS: 'transfer_pairs',
  IMPORT_PRESETS: 'import_presets',
  IMPORT_DRAFTS: 'import_drafts',
  IMPORT_DRAFT_FILES: 'import_draft_files',
  IMPORT_MEMORY: 'import_memory',
  AUDIT_LOGS: 'audit_logs',
  SUGGESTIONS: 'suggestions',
  MCP_CONNECTIONS: 'mcp_connections',
  MCP_TOKENS: 'mcp_tokens',
} as const;

export type CollectionName = typeof COLLECTIONS[keyof typeof COLLECTIONS];
