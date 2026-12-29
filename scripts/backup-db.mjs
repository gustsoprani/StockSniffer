/**
 * Backup do D1 de produção, rodado pelo dono: exporta para `local/`, que fica
 * fora do Git porque o arquivo tem os produtos e os preços-alvo. Depois
 * restaura num banco local vazio e mostra quantas linhas voltaram, porque um
 * backup que ninguém restaurou pode não servir.
 *
 * Uso: npm run db:backup (com `-- --local`, exporta o banco local, para testar o script)
 *
 * Enquanto o export roda, o D1 não atende outras consultas. Uma checagem que
 * caia nesses segundos falha e volta à fila sozinha.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';

const WRANGLER = 'node_modules/wrangler/bin/wrangler.js';
const TABLES = ['products', 'stores', 'sources', 'snapshots', 'alerts'];
const RESTORE_DIR = 'local/restore-check';

function wrangler(args, options = {}) {
	const result = spawnSync(process.execPath, [WRANGLER, ...args], { encoding: 'utf8', ...options });
	if (result.status !== 0) {
		if (result.stderr || result.stdout) console.error(result.stderr || result.stdout);
		throw new Error(`o comando falhou: wrangler ${args.slice(0, 3).join(' ')}`);
	}
	return result.stdout;
}

/** Data e hora de Brasília para o nome do arquivo: 2026-12-28-1530. */
function stamp(date) {
	return date.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 16).replace(' ', '-').replace(':', '');
}

const origin = process.argv.includes('--local') ? '--local' : '--remote';
const file = `local/backup-${stamp(new Date())}${origin === '--local' ? '-local' : ''}.sql`;

mkdirSync('local', { recursive: true });
wrangler(['d1', 'export', 'DB', origin, '--output', file, '--skip-confirmation'], { stdio: 'inherit' });

rmSync(RESTORE_DIR, { recursive: true, force: true });
try {
	const target = ['d1', 'execute', 'DB', '--local', '--persist-to', RESTORE_DIR];
	wrangler([...target, '--file', file]);
	const counts = TABLES.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(', ');
	const [{ results }] = JSON.parse(wrangler([...target, '--json', '--command', `SELECT ${counts}`]));
	console.log(`\nBackup em ${file} (${Math.ceil(statSync(file).size / 1024)} KB), restaurado num banco vazio para conferir:`);
	for (const [table, count] of Object.entries(results[0])) console.log(`  ${table}: ${count}`);
} finally {
	rmSync(RESTORE_DIR, { recursive: true, force: true });
}
