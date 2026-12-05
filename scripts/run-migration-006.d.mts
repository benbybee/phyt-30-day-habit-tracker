export type Migration006Report = Record<string, unknown> & { mode: 'dry-run' | 'apply' };

export function runMigration006(opts: {
  connectionString: string;
  dryRun: boolean;
}): Promise<Migration006Report>;
