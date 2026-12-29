/**
 * Leitura à mão dos campos que as lojas mandam em JSON. Sem Zod: a primeira
 * validação dele em cada isolate custava uns 1,7 ms dos 10 ms de CPU, e ele
 * sozinho ocupava quase todo o pacote do Worker.
 */

export function invalid(path: string, expected: string): never {
	throw new Error(`${path}: esperava ${expected}`);
}

export function asRecord(value: unknown, path: string): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'objeto');
	return value as Record<string, unknown>;
}
