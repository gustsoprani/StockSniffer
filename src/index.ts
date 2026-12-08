import { handleRequest } from './http/router';
import { getChecker } from './scheduler/checker';

export { Checker } from './scheduler/checker';

export default {
	fetch(request, env) {
		return handleRequest(request, env);
	},

	// Só repassa: a CPU das checagens conta no Durable Object, não aqui.
	async scheduled(_controller, env) {
		await getChecker(env).runDue(Date.now());
	},
} satisfies ExportedHandler<Env>;
