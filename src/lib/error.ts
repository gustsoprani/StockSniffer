/** A mensagem de um erro, também quando o que foi lançado não é um `Error`. */
export function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
