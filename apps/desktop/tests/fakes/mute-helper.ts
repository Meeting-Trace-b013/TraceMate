import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

/** A controlled stand-in for a platform mute helper process. */
export class FakeMuteHelper extends EventEmitter {
  reply: string | null = 'unmuted\n';
  requests: string[] = [];
  killed = false;
  readonly stdout = new PassThrough();
  readonly stdin = new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      this.requests.push(chunk.toString());
      if (this.reply !== null) this.output(this.reply);
      done();
    },
  });

  output(text: string): void {
    this.stdout.emit('data', text);
  }

  kill(): boolean {
    this.killed = true;
    this.emit('close');
    return true;
  }
}
