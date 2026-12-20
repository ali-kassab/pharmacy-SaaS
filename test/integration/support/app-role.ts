/**
 * The restricted role the Row-Level Security policies apply to. Tests derive its connection
 * string from DATABASE_URL, so no extra credential is needed for local or CI runs.
 */
export function applicationRoleUrl(base: string): string {
  const url = new URL(base);
  url.username = 'pharmacy_app';
  url.password = '';
  return url.toString();
}

export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required for the integration tests');
  }
  return url;
}
