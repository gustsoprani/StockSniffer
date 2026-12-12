/**
 * Trava do deploy automático: lista as migrações que ainda não rodaram no D1
 * remoto e falha se alguma tiver um comando que apaga ou reescreve dados.
 * Migração assim roda na mão (o deploy segue depois que ela estiver aplicada).
 *
 * Uso: node scripts/check-migrations.mjs <saída JSON do `wrangler d1 execute --json` com as aplicadas>
 * No GitHub Actions, grava `pending=true|false` em $GITHUB_OUTPUT.
 */
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS_DIR = 'migrations';

/** Comandos que apagam ou reescrevem dados. `INSERT OR REPLACE` apaga a linha antiga antes de inserir. */
const DESTRUCTIVE = /\b(DROP|DELETE|TRUNCATE|RENAME|UPDATE|REPLACE)\b/gi;

/** Tira comentários e textos entre aspas, para um "delete" num comentário ou num valor padrão não contar. */
function stripCommentsAndStrings(sql) {
	return sql
		.replace(/--[^\n]*/g, ' ')
		.replace(/\/\*[\s\S]*?\*\//g, ' ')
		.replace(/'(?:[^']|'')*'/g, "''");
}

function appliedNames(path) {
	const parsed = JSON.parse(readFileSync(path, 'utf8'));
	return new Set(parsed.flatMap((result) => result.results.map((row) => row.name)));
}

const applied = appliedNames(process.argv[2]);
const pending = readdirSync(MIGRATIONS_DIR)
	.filter((name) => name.endsWith('.sql') && !applied.has(name))
	.sort();

if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending.length > 0}\n`);
if (pending.length === 0) {
	console.log('Nenhuma migração pendente.');
	process.exit(0);
}

console.log(`Migrações pendentes: ${pending.join(', ')}`);
const blocked = pending.flatMap((name) => {
	const found = new Set(
		[...stripCommentsAndStrings(readFileSync(`${MIGRATIONS_DIR}/${name}`, 'utf8')).matchAll(DESTRUCTIVE)].map((m) => m[1].toUpperCase()),
	);
	return found.size > 0 ? [`${name} (${[...found].join(', ')})`] : [];
});
if (blocked.length > 0) {
	console.error(`Migração que apaga ou reescreve dados: ${blocked.join('; ')}.`);
	console.error('Ela não roda no deploy automático. Aplique na mão e rode este job de novo:');
	console.error('  npx wrangler d1 migrations apply DB --remote');
	process.exit(1);
}
