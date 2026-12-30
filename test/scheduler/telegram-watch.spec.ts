import { describe, expect, it } from 'vitest';
import { TelegramWatch } from '../../src/scheduler/telegram-watch';
import type { Notifier } from '../../src/telegram/client';
import { NOW } from '../db/helpers';

const HOUR = 60 * 60 * 1000;

/** O armazenamento do objeto, na memória. Com `broken`, nada é gravado nem apagado. */
function fakeStorage({ broken = false } = {}) {
	const values = new Map<string, unknown>();
	const write = async <T>(change: () => T): Promise<T> => {
		if (broken) throw new Error('armazenamento fora');
		return change();
	};
	return {
		get: async (key: string) => values.get(key),
		put: (key: string, value: unknown) => write(() => void values.set(key, value)),
		delete: (key: string) => write(() => values.delete(key)),
	} as unknown as DurableObjectStorage;
}

const accepts: Notifier = async () => {};
const refuses: Notifier = async () => {
	throw new Error('HTTP 502');
};
const MESSAGE = { html: 'aviso' };

describe('TelegramWatch', () => {
	it('recusas seguidas: guarda a hora da primeira e a da última tentativa', async () => {
		const watch = new TelegramWatch(fakeStorage());
		await expect(watch.watch(refuses, NOW)(MESSAGE)).rejects.toThrow('HTTP 502');
		await expect(watch.watch(refuses, NOW + HOUR)(MESSAGE)).rejects.toThrow('HTTP 502');
		expect(await watch.outage()).toEqual({ since: NOW, triedAt: NOW + HOUR });

		await watch.watch(accepts, NOW + 2 * HOUR)(MESSAGE);
		expect(await watch.outage()).toBeUndefined();
	});

	it('o armazenamento fora do ar não muda o resultado do envio', async () => {
		const watch = new TelegramWatch(fakeStorage({ broken: true }));
		// O erro que chega a quem enviou é o do Telegram, e não o da anotação.
		await expect(watch.watch(refuses, NOW)(MESSAGE)).rejects.toThrow('HTTP 502');

		const storage = fakeStorage({ broken: true });
		const marked = new TelegramWatch({ ...storage, get: (async () => ({ since: NOW, triedAt: NOW })) as unknown as typeof storage.get });
		await expect(marked.watch(accepts, NOW)(MESSAGE)).resolves.toBeUndefined();
	});
});
