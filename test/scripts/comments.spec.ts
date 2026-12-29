import { describe, expect, it } from 'vitest';

/**
 * Tudo o que o repositório publica em código. As fixtures ficam de fora, porque
 * são páginas de loja, e este arquivo também, por ter os exemplos.
 */
const FILES: Record<string, string> = import.meta.glob(
	[
		'../../src/**/*.ts',
		'../../test/**/*.ts',
		'../../scripts/*.mjs',
		'../../migrations/*.sql',
		'../../wrangler.jsonc',
		'../../.github/workflows/*.yml',
		'!../../test/scripts/comments.spec.ts',
	],
	{ query: '?raw', import: 'default', eager: true },
);

/**
 * Referência que quem lê o repositório não tem como consultar: o documento
 * local do projeto, seção e etapa dele, versão do plano ("v2" com o número
 * depois do ponto) e data de decisão. O comentário traz o motivo escrito ali.
 */
const PRIVATE_REFERENCE = /PROJETO\.md|\bv\d+\.\d+\b(?!\.\d)|\bse[çc][ãa]o \d|\betapa \d|\bdecis[ãa]o de \d/i;

function privateReferences(code: string): string[] {
	return code.split('\n').filter((line) => PRIVATE_REFERENCE.test(line));
}

describe('comentários sem referência a documento que não está no repositório', () => {
	it('acha os arquivos', () => {
		const paths = Object.keys(FILES);
		for (const folder of ['/src/', '/scripts/', '/migrations/', '/workflows/']) expect(paths.some((p) => p.includes(folder))).toBe(true);
		expect(paths).toContain('../../wrangler.jsonc');
		expect(paths.length).toBeGreaterThan(80);
	});

	// Se falhar, troque a referência pelo motivo.
	it('nenhum arquivo tem uma', () => {
		const found = Object.entries(FILES).flatMap(([path, code]) => privateReferences(code).map((line) => `${path}: ${line.trim()}`));
		expect(found).toEqual([]);
	});

	it.each(['(seção 7.2 do documento)', 'docs/PROJETO.md', 'mudou (v2.19)', 'Etapa 6b', 'decisão de 14/12'])('acha: %s', (line) => {
		expect(privateReferences(`// ${line}`)).toHaveLength(1);
	});

	it.each(['actions/checkout@abc # v7.0.1', 'a seção de tamanhos', 'versão 2.0 do tema'])('deixa passar: %s', (line) => {
		expect(privateReferences(line)).toEqual([]);
	});
});
