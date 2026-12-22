import type { TextWorkerFile } from '../../story-guides/text/book-text-reader';
import { answerTextWorker } from '../../story-guides/text/text-worker-thread';
import { readEpubPassages } from './epub-passages';
import type { ReadPassages } from './foliate-passages';

void answerTextWorker<TextWorkerFile, ReadPassages>((data) => readEpubPassages(data.absolutePath, data.limits));
