import { describe, expect, it } from 'vitest';
import INITIAL_MIGRATION from '../../migrations/0001_init.sql?raw';
import { appliedNames, destructiveCommands, pendingMigrations } from '../../scripts/migration-rules.mjs';

describe('destructiveCommands', () => {
	it('acha cada comando que apaga ou reescreve dados', () => {
		for (const sql of [
			'DROP TABLE x;',
			'DELETE FROM x;',
			'TRUNCATE x;',
			'ALTER TABLE x RENAME TO y;',
			'UPDATE x SET a = 1;',
			'INSERT OR REPLACE INTO x VALUES (1);',
		]) {
			expect(destructiveCommands(sql), sql).toHaveLength(1);
		}
	});

	it('ignora maiúsculas e devolve sem repetir, na ordem', () => {
		expect(destructiveCommands('update x set a = 1; drop table y; UPDATE z SET b = 2;')).toEqual(['UPDATE', 'DROP']);
	});

	it('migração aditiva passa', () => {
		expect(destructiveCommands('ALTER TABLE sources ADD COLUMN image_url TEXT;\nCREATE INDEX i ON sources (a);')).toEqual([]);
	});

	it('palavra em comentário ou em texto entre aspas não conta', () => {
		const sql = [
			'-- DROP a coluna velha depois',
			'/* DELETE FROM x; */',
			"ALTER TABLE x ADD COLUMN note TEXT DEFAULT 'delete me';",
			"INSERT INTO y VALUES ('it''s an UPDATE');",
		].join('\n');
		expect(destructiveCommands(sql)).toEqual([]);
	});

	it('palavra dentro de outra não conta, mas comando depois do comentário conta', () => {
		expect(destructiveCommands('ALTER TABLE x ADD COLUMN updated_at INTEGER; -- nada\nDROP INDEX i;')).toEqual(['DROP']);
	});

	it.each([
		["INSERT INTO x VALUES ('a -- b'); DELETE FROM x;", 'DELETE'],
		["INSERT INTO x VALUES ('/*'); DROP TABLE y; INSERT INTO x VALUES ('*/');", 'DROP'],
		['ALTER TABLE x ADD COLUMN "a -- b" TEXT; UPDATE x SET a = 1;', 'UPDATE'],
	])('marca de comentário entre aspas não esconde o comando seguinte: %s', (sql, command) => {
		expect(destructiveCommands(sql)).toEqual([command]);
	});

	it.each([
		"-- it's\nDELETE FROM x; -- it's",
		"/* it's */ DELETE FROM x; /* it's */",
		`ALTER TABLE x ADD COLUMN "it's" TEXT; DELETE FROM x; SELECT 'a';`,
		"ALTER TABLE x ADD COLUMN [it's] TEXT; DELETE FROM x; SELECT 'a';",
		"ALTER TABLE x ADD COLUMN `it's` TEXT; DELETE FROM x; SELECT 'a';",
	])('aspa solta num comentário ou num nome não esconde o comando seguinte: %s', (sql) => {
		expect(destructiveCommands(sql)).toEqual(['DELETE']);
	});

	it.each(["INSERT INTO x VALUES ('a); DELETE FROM x;", '/* nota; DELETE FROM x;'])('texto que não fecha não esconde nada: %s', (sql) => {
		expect(destructiveCommands(sql)).toEqual(['DELETE']);
	});

	it('nome de coluna entre aspas não conta', () => {
		expect(destructiveCommands('CREATE TABLE x ("update" TEXT, [delete] TEXT, `drop` TEXT);')).toEqual([]);
	});

	it('ON DELETE e ON UPDATE da chave estrangeira não contam, e o comando ao lado conta', () => {
		const table = 'CREATE TABLE y (x_id INTEGER REFERENCES x (id) ON DELETE CASCADE\n\ton update SET NULL);';
		expect(destructiveCommands(table)).toEqual([]);
		expect(destructiveCommands(`${table}\nDELETE FROM x;`)).toEqual(['DELETE']);
	});

	it('gatilho que apaga conta', () => {
		expect(destructiveCommands('CREATE TRIGGER t AFTER INSERT ON x BEGIN DELETE FROM y; END;')).toEqual(['DELETE']);
	});

	// O CI de uma cópia do projeto cria o banco do zero, e a trava olha todas as migrações.
	it('a migração inicial passa', () => {
		expect(INITIAL_MIGRATION).toContain('ON DELETE CASCADE');
		expect(destructiveCommands(INITIAL_MIGRATION)).toEqual([]);
	});
});

describe('pendingMigrations', () => {
	it('só .sql ainda não aplicadas, em ordem', () => {
		const applied = appliedNames(JSON.stringify([{ results: [{ name: '0001_init.sql' }], success: true }]));
		expect(pendingMigrations(['0003_c.sql', 'README.md', '0001_init.sql', '0002_b.sql'], applied)).toEqual(['0002_b.sql', '0003_c.sql']);
	});

	it('tudo aplicado: nada pendente', () => {
		const applied = appliedNames(JSON.stringify([{ results: [{ name: '0001_init.sql' }, { name: '0002_b.sql' }] }]));
		expect(pendingMigrations(['0001_init.sql', '0002_b.sql'], applied)).toEqual([]);
	});
});
