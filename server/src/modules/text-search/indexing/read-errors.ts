import { BookTextError } from '../../story-guides/text/book-text.types';

/** The tool that reads the format could not be started, which says nothing about the file. */
export class ReaderUnavailableError extends BookTextError {
  constructor(message: string) {
    super('unreadable', message);
    this.name = 'ReaderUnavailableError';
  }
}
