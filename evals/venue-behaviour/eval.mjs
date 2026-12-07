import { prepare, prompt } from './prepare.mjs';

const [command, id, ...args] = process.argv.slice(2);
try {
  if (command === 'prepare' && (args.length === 2 || args.length === 3)) {
    console.log(JSON.stringify(prepare(id, ...args), null, 2));
  } else if (command === 'prompt' && args.length === 1) {
    console.log(prompt(id, args[0]));
  } else if (command === 'score' && (args.length === 1 || args.length === 2)) {
    const { score } = await import('./score.mjs');
    const result = await score(id, ...args);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'pass') process.exitCode = result.status === 'fail' ? 1 : 2;
  } else {
    throw Error(
      'Usage: eval.mjs prepare CASE OUTPUT {baseline|current|none} [CAPTURE] | prompt CASE SEED | score CASE RESULT-DIR [CAPTURE]',
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
