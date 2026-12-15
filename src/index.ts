import { DAILY_CRON } from './config';
import { handleRequest } from './http/router';
import { getChecker } from './scheduler/checker';

export { Checker } from './scheduler/checker';

export default {
	fetch(request, env) {
		return handleRequest(request, env);
	},

	// Só repassa: a CPU das checagens conta no Durable Object, não aqui.
	async scheduled(controller, env) {
		const checker = getChecker(env);
		if (controller.cron === DAILY_CRON) await checker.runDaily(Date.now());
		else await checker.runDue(Date.now());
	},
} satisfies ExportedHandler<Env>;
