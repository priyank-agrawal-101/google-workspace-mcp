import { Operations } from '../../src/persistence/operations.js';
import { AppError } from '../../src/errors.js';

const ops = new Operations(process.argv[2]!);
try {
  const claim = ops.claim('shared-account', 'gmail_send_email', process.argv[3], 'hash');
  ops.dispatch(claim.id, 2, true);
  process.stdout.write('reserved\n');
} catch (e) { process.stdout.write((e instanceof AppError ? e.code : 'ERROR') + '\n'); }
finally { ops.close(); }
