require('reflect-metadata');
const { randomUUID } = require('node:crypto');
const { Duplex } = require('node:stream');
const { IncomingMessage, ServerResponse } = require('node:http');
const { Module, UnauthorizedException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { UsersController } = require('../dist/users/users.controller');
const { UsersService } = require('../dist/users/users.service');
const { UsersRepository } = require('../dist/users/users.repository');
const {
  UsersAuthGuard,
  UsersAuthenticator,
  UnconfiguredUsersAuthenticator,
} = require('../dist/users/users-auth');

function repositoryDouble() {
  const rows = new Map();
  const calls = [];
  return {
    calls,
    rows,
    async upsert(identity, summaryLength) {
      calls.push({ identity, summaryLength });
      const key = JSON.stringify([identity.iss, identity.sub]);
      const previous = rows.get(key);
      const user = {
        id: previous?.id ?? randomUUID(),
        email: identity.email ?? previous?.email ?? null,
        summaryLength: summaryLength ?? previous?.summaryLength ?? 'standard',
        createdAt: previous?.createdAt ?? new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      };
      rows.set(key, user);
      return user;
    },
  };
}

async function createApp(repository, authenticator) {
  class TestModule {}
  Module({
    controllers: [UsersController],
    providers: [
      UsersService,
      UsersAuthGuard,
      { provide: UsersRepository, useValue: repository },
      authenticator
        ? { provide: UsersAuthenticator, useValue: authenticator }
        : {
            provide: UsersAuthenticator,
            useClass: UnconfiguredUsersAuthenticator,
          },
    ],
  })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  await app.init();
  return app;
}

// Запрос проходит настоящий Express/Nest pipeline без открытия сетевого порта.
function request(app, method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    });
    const req = new IncomingMessage(socket);
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;
    req.complete = true;
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost', ...headers };
    const data = body === undefined ? '' : JSON.stringify(body);
    if (body !== undefined) {
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(data));
    }
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    const timer = setTimeout(
      () => reject(new Error('Request timed out')),
      3000,
    );
    res.on('error', reject);
    res.on('finish', () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString();
      const payload = raw.slice(raw.indexOf('\r\n\r\n') + 4);
      socket.destroy();
      try {
        resolve({
          status: res.statusCode,
          body: payload ? JSON.parse(payload) : undefined,
        });
      } catch (error) {
        reject(error);
      }
    });
    app.getHttpServer().emit('request', req, res);
    if (data) req.push(data);
    req.push(null);
  });
}

const { ConfigModule } = require('@nestjs/config');
const { AuthModule } = require('../dist/auth/auth.module');

async function createMockApp(
  repository,
  config = { NODE_ENV: 'test', AUTH_MODE: 'mock' },
) {
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        skipProcessEnv: true,
        load: [() => config],
      }),
      AuthModule,
    ],
    controllers: [UsersController],
    providers: [
      UsersService,
      { provide: UsersRepository, useValue: repository },
    ],
  })(TestModule);
  const app = await NestFactory.create(TestModule, {
    logger: false,
    abortOnError: false,
  });
  await app.init();
  return app;
}

module.exports = { repositoryDouble, createApp, createMockApp, request };
