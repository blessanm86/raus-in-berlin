import { telemetryFromEnvironment, createOtlpSession } from '../observability/otlp.js';
// Snapshot only the opt-in configuration before instrumented application modules. No exporter exists until collect/check.
const configuration = telemetryFromEnvironment(process.env);
const { runCollectorCli } = await import('./app.js');
const { defaultServices } = await import('./config.js');
process.exitCode = await runCollectorCli(process.argv.slice(2), {
  createServices: defaultServices,
  createTelemetry: (providerIds) => createOtlpSession(configuration, providerIds),
  signals: {
    subscribe(handler) {
      const interrupt = () => handler('SIGINT');
      const terminate = () => handler('SIGTERM');
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', terminate);
      return () => {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', terminate);
      };
    },
  },
  io: {
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
  },
});
