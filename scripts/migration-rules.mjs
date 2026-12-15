/**
 * Regras da trava de migração, sem acesso a disco, para os testes rodarem
 * igual ao CI. Quem lê os arquivos é o `check-migrations.mjs`.
 */

/** Comandos que apagam ou reescrevem dados. `INSERT OR REPLACE` apaga a linha antiga antes de inserir. */
const DESTRUCTIVE = /\b(DROP|DELETE|TRUNCATE|RENAME|UPDATE|REPLACE)\b/gi;

/**
 * Tira comentários e textos entre aspas, para um "delete" num comentário ou num valor padrão não contar.
 * @param {string} sql
 */
export function stripCommentsAndStrings(sql) {
	return sql
		.replace(/--[^\n]*/g, ' ')
		.replace(/\/\*[\s\S]*?\*\//g, ' ')
		.replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * Comandos destrutivos da migração, em maiúsculas e sem repetir, na ordem em que aparecem.
 * @param {string} sql
 * @returns {string[]}
 */
export function destructiveCommands(sql) {
	return [...new Set([...stripCommentsAndStrings(sql).matchAll(DESTRUCTIVE)].map((m) => m[1].toUpperCase()))];
}

/**
 * Nomes das migrações já aplicadas, da saída de `wrangler d1 execute --json`.
 * @param {string} json
 * @returns {Set<string>}
 */
export function appliedNames(json) {
	/** @type {Array<{ results: Array<{ name: string }> }>} */
	const parsed = JSON.parse(json);
	return new Set(parsed.flatMap((result) => result.results.map((row) => row.name)));
}

/**
 * Arquivos `.sql` que ainda não rodaram, em ordem.
 * @param {readonly string[]} files
 * @param {Set<string>} applied
 * @returns {string[]}
 */
export function pendingMigrations(files, applied) {
	return files.filter((name) => name.endsWith('.sql') && !applied.has(name)).sort();
}
