// Типы используемой части API jsdom. Парсер работает только с DOM без выполнения JS.
declare module 'jsdom' {
  export class VirtualConsole {}
  export class JSDOM {
    constructor(
      html: string,
      options?: { url?: string; virtualConsole?: VirtualConsole },
    );
    window: { document: Document; close(): void };
  }
}
