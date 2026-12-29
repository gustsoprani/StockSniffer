/**
 * Trabalhos em andamento, um por id. Quem pede um que já começou espera o
 * resultado dele, em vez de começar outro.
 *
 * Fica só na memória, e aqui isso basta: o Durable Object não sai da memória
 * enquanto tem trabalho em andamento.
 */
export class InFlight<T> {
	private readonly running = new Map<number, Promise<T>>();

	has(id: number): boolean {
		return this.running.has(id);
	}

	run(id: number, start: () => Promise<T>): Promise<T> {
		const current = this.running.get(id);
		if (current) return current;
		const work = start().finally(() => this.running.delete(id));
		this.running.set(id, work);
		return work;
	}
}
