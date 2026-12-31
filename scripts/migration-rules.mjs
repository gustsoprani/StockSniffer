/**
 * Regras da trava de migração, sem acesso a disco, para os testes rodarem
 * igual ao CI. Quem lê os arquivos é o `check-migrations.mjs`.
 */

/** Comandos que apagam ou reescrevem dados. `INSERT OR REPLACE` apaga a linha antiga antes de inserir. */
const DESTRUCTIVE = /\b(DROP|DELETE|TRUNCATE|RENAME|UPDATE|REPLACE)\b/gi;

/**
 * Comentário ou texto entre aspas, o que abrir primeiro, como o SQLite lê. Um `--` dentro de aspas faz parte
 * do texto, e uma aspa dentro de um comentário não abre texto nenhum. Tirar um tipo de cada vez erra um dos
 * dois casos e esconde o comando que vem depois. O que não fecha fica, e a trava erra para o lado seguro.
 */
const COMMENT_OR_QUOTED = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g;

/** O que a chave estrangeira faz quando a linha de cima muda. Faz parte do `CREATE TABLE` e não mexe em dado nenhum na hora. */
const FOREIGN_KEY_ACTION = /\bON\s+(?:DELETE|UPDATE)\b/gi;

/**
 * Só os comandos: um "delete" num comentário, num valor padrão ou numa chave estrangeira não conta.
 * @param {string} sql
 */
function commandsOnly(sql) {
	return sql.replace(COMMENT_OR_QUOTED, ' ').replace(FOREIGN_KEY_ACTION, ' ');
}

/**
 * Comandos destrutivos da migração, em maiúsculas e sem repetir, na ordem em que aparecem.
 * @param {string} sql
 * @returns {string[]}
 */
export function destructiveCommands(sql) {
	return [...new Set([...commandsOnly(sql).matchAll(DESTRUCTIVE)].map((m) => m[1].toUpperCase()))];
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
