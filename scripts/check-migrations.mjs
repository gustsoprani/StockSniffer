/**
 * Trava do deploy automático: lista as migrações que ainda não rodaram no D1
 * remoto e falha se alguma tiver um comando que apaga ou reescreve dados.
 * Migração assim roda na mão (o deploy segue depois que ela estiver aplicada).
 *
 * Uso: node scripts/check-migrations.mjs <saída JSON do `wrangler d1 execute --json` com as aplicadas>
 * No GitHub Actions, grava `pending=true|false` em $GITHUB_OUTPUT.
 */
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { appliedNames, destructiveCommands, pendingMigrations } from './migration-rules.mjs';

const MIGRATIONS_DIR = 'migrations';

const applied = appliedNames(readFileSync(process.argv[2], 'utf8'));
const pending = pendingMigrations(readdirSync(MIGRATIONS_DIR), applied);

if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending.length > 0}\n`);
if (pending.length === 0) {
	console.log('Nenhuma migração pendente.');
	process.exit(0);
}

console.log(`Migrações pendentes: ${pending.join(', ')}`);
const blocked = pending.flatMap((name) => {
	const found = destructiveCommands(readFileSync(`${MIGRATIONS_DIR}/${name}`, 'utf8'));
	return found.length > 0 ? [`${name} (${found.join(', ')})`] : [];
});
if (blocked.length > 0) {
	console.error(`Migração que apaga ou reescreve dados: ${blocked.join('; ')}.`);
	console.error('Ela não roda no deploy automático. Aplique na mão e rode este job de novo:');
	console.error('  npx wrangler d1 migrations apply DB --remote');
	process.exit(1);
}
