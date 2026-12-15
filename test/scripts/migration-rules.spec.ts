import { describe, expect, it } from 'vitest';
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
