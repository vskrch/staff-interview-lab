/**
 * Preloaded with `NODE_OPTIONS=--require` around `next build` (SPEC §4, §11).
 * Refuses and logs every outbound connection to a non-loopback address.
 * The log file is named by EGRESS_LOG; verify fails when it is non-empty.
 */
"use strict";

const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const fs = require("node:fs");

const LOG = process.env.EGRESS_LOG;

function isLoopbackHost(host) {
  if (!host) return true; // undefined host means the local machine
  const value = String(host)
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    value === "localhost" ||
    value === "::1" ||
    value === "0:0:0:0:0:0:0:1" ||
    value === "::ffff:127.0.0.1" ||
    value.startsWith("127.")
  );
}

function record(target) {
  const line = `${new Date().toISOString()} blocked ${target}\n`;
  if (LOG) {
    try {
      fs.appendFileSync(LOG, line);
    } catch {
      process.stderr.write(`deny-egress: cannot write ${LOG}\n`);
    }
  }
  process.stderr.write(`deny-egress: ${target}\n`);
}

function blocked(target) {
  record(target);
  const error = new Error(`Outbound network access is forbidden: ${target}`);
  error.code = "EEGRESS";
  return error;
}

function assertHost(host, detail) {
  if (!isLoopbackHost(host)) throw blocked(`${detail} host=${host}`);
}

function targetFromArgs(args) {
  const first = args[0];
  if (typeof first === "string" && first.startsWith("/")) return null; // unix socket
  if (first && typeof first === "object") {
    if (typeof first.path === "string" && first.path.startsWith("/"))
      return null;
    return {
      host: first.host ?? first.hostname,
      port: first.port,
    };
  }
  return { host: args[1], port: args[0] };
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const target = targetFromArgs(args);
  if (target) {
    assertHost(target.host, `tcp:${target.port ?? ""}`);
  }
  return originalConnect.apply(this, args);
};

const originalTlsConnect = tls.connect;
tls.connect = function connect(...args) {
  const target = targetFromArgs(args);
  if (target) {
    assertHost(target.host, `tls:${target.port ?? ""}`);
  }
  return originalTlsConnect.apply(this, args);
};

function wrapDns(fn) {
  return function lookup(hostname, ...rest) {
    assertHost(hostname, "dns");
    return fn.call(this, hostname, ...rest);
  };
}

dns.lookup = wrapDns(dns.lookup);
if (dns.promises && dns.promises.lookup) {
  dns.promises.lookup = wrapDns(dns.promises.lookup);
}

function wrapRequest(module, name, fn) {
  module[name] = function request(...args) {
    const first = args[0];
    const host =
      typeof first === "string"
        ? new URL(first).hostname
        : ((first && (first.host ?? first.hostname)) ?? args[1]);
    assertHost(host, `${name}:${host ?? "unknown"}`);
    return fn.apply(this, args);
  };
}

wrapRequest(http, "request", http.request);
wrapRequest(https, "request", https.request);
wrapRequest(http, "get", http.get);
wrapRequest(https, "get", https.get);
