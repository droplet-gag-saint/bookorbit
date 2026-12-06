import type { TextWorkerFile } from '../../story-guides/text/book-text-reader';
import { answerTextWorker } from '../../story-guides/text/text-worker-thread';
import { readFoliatePassages, type ReadPassages } from './foliate-passages';

void answerTextWorker<TextWorkerFile, ReadPassages>((data) => readFoliatePassages(data.absolutePath, data.foliateDir, data.limits));
