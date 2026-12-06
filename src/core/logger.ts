import fs from "fs";
import path from "path";
import chalk from "chalk";
import env from "@/config/env.js";
import { getRequestId } from "@/core/requestContext.js";

type LogEntry = {
    time: string;
    level: LogLevel;
    requestId: string | null;
    message: string;
    meta?: unknown;
};

export type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
};

const isProd = env.NODE_ENV === "production";
const logToFile = env.LOG_TO_FILE === "true";

const parseLogLevel = (levelStr?: string): LogLevel => {
    const normalized = levelStr?.toLowerCase();
    if (normalized && normalized in LOG_LEVEL_PRIORITY) {
        return normalized as LogLevel;
    }
    return isProd ? "info" : "debug";
};

const activeLogLevelPriority = LOG_LEVEL_PRIORITY[parseLogLevel(env.LOG_LEVEL)];

const shouldLog = (level: LogLevel): boolean => {
    return LOG_LEVEL_PRIORITY[level] >= activeLogLevelPriority;
};

// ---------------- SAFE SERIALIZER ----------------

const createSafeReplacer = () => {
    const seen = new WeakSet();

    return function (this: unknown, _key: string, value: unknown) {
        if (typeof value === "bigint") {
            return value.toString();
        }

        if (typeof value === "object" && value !== null) {
            if (seen.has(value)) {
                return "[Circular]";
            }
            seen.add(value);
        }

        if (value instanceof Error) {
            const errObj: Record<string, unknown> = {
                name: value.name,
                message:
                    value.message ||
                    (value as { error?: { message?: string } }).error
                        ?.message ||
                    "",
                stack: value.stack,
            };

            for (const prop of Object.getOwnPropertyNames(value)) {
                if (prop !== "name" && prop !== "message" && prop !== "stack") {
                    errObj[prop] = (
                        value as unknown as Record<string, unknown>
                    )[prop];
                }
            }

            return errObj;
        }

        return value;
    };
};

export const safeStringify = (val: unknown): string => {
    try {
        return JSON.stringify(val, createSafeReplacer());
    } catch {
        try {
            return String(val);
        } catch {
            return "[Unserializable Object]";
        }
    }
};

// ---------------- STREAMS ----------------

const logDir = path.resolve(process.cwd(), "logs");

let currentDate = "";
let accessStream: fs.WriteStream | null = null;
let errorStream: fs.WriteStream | null = null;
let appStream: fs.WriteStream | null = null;

const getDate = () => {
    const dateStr = new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        
    }).format(new Date());

    return dateStr;
};

const handleStreamError = (err: Error) => {
    console.error("Log stream error:", err.message);
};

const ensureLogDir = () => {
    if (logToFile && !fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
    }
};

const createStreams = () => {
    const date = getDate();

    if (date === currentDate && accessStream && errorStream && appStream) {
        return;
    }

    ensureLogDir();

    currentDate = date;

    accessStream?.end();
    errorStream?.end();
    appStream?.end();

    accessStream = fs.createWriteStream(
        path.join(logDir, `access-${date}.log`),
        { flags: "a" },
    );
    accessStream.on("error", handleStreamError);

    errorStream = fs.createWriteStream(path.join(logDir, `error-${date}.log`), {
        flags: "a",
    });
    errorStream.on("error", handleStreamError);

    appStream = fs.createWriteStream(path.join(logDir, `app-${date}.log`), {
        flags: "a",
    });
    appStream.on("error", handleStreamError);
};

const writeToFile = (level: LogLevel, text: string) => {
    if (!logToFile) return;

    try {
        createStreams();

        appStream?.write(text + "\n");

        if (level === "error") {
            errorStream?.write(text + "\n");
        } else {
            accessStream?.write(text + "\n");
        }
    } catch (err) {
        console.error("Failed to write log to file:", err);
    }
};

const flushStreams = async (): Promise<void> => {
    if (!logToFile) return;

    const streams = [accessStream, errorStream, appStream].filter(
        (s): s is fs.WriteStream => s !== null,
    );

    await Promise.all(
        streams.map(
            (stream) =>
                new Promise<void>((resolve) => {
                    stream.end(() => resolve());
                }),
        ),
    );

    accessStream = null;
    errorStream = null;
    appStream = null;
    currentDate = "";
};

// ---------------- FORMATTING & DISPATCH ----------------

const getColor = (level: LogLevel) => {
    switch (level) {
        case "info":
            return chalk.blue;
        case "error":
            return chalk.red;
        case "warn":
            return chalk.yellow;
        case "debug":
            return chalk.gray;
    }
};

const normalizeInput = (
    messageOrError: unknown,
    meta?: unknown,
): { message: string; meta?: unknown } => {
    if (messageOrError instanceof Error) {
        const message =
            messageOrError.message ||
            (messageOrError as { error?: { message?: string } }).error
                ?.message ||
            messageOrError.name ||
            "Error";

        return {
            message,
            meta: meta !== undefined ? meta : messageOrError,
        };
    }

    const message =
        typeof messageOrError === "string"
            ? messageOrError
            : safeStringify(messageOrError);

    return {
        message,
        meta,
    };
};

const log = (level: LogLevel, messageOrError: unknown, rawMeta?: unknown) => {
    if (!shouldLog(level)) return;

    const { message, meta } = normalizeInput(messageOrError, rawMeta);
    const requestId = getRequestId();
    const isoTime = new Date().toISOString();

    const logObject: LogEntry = {
        time: isoTime,
        level,
        requestId: requestId ?? null,
        message,
    };

    if (meta !== undefined) {
        logObject.meta = meta;
    }

    // ---------- PROD STRUCTURED JSON ----------
    if (isProd) {
        const json = safeStringify(logObject);

        if (level === "error") {
            console.error(json);
        } else if (level === "warn") {
            console.warn(json);
        } else {
            console.log(json);
        }

        writeToFile(level, json);
        return;
    }

    // ---------- DEV PRETTY PRINT ----------
    const color = getColor(level);
    const formattedTime = new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
        hourCycle: "h23",
    }).format(new Date());
    const prefix = `${chalk.gray(formattedTime)} ${color(level.toUpperCase().padEnd(5))} ${chalk.cyan(requestId ?? "-")}`;
    const text = `${prefix} ${message}`;

    const consoleFn =
        level === "error"
            ? console.error
            : level === "warn"
              ? console.warn
              : console.log;

    if (meta !== undefined) {
        consoleFn(text, meta);
    } else {
        consoleFn(text);
    }

    writeToFile(level, safeStringify(logObject));
};

export interface Logger {
    info(messageOrError: unknown, meta?: unknown): void;
    error(messageOrError: unknown, meta?: unknown): void;
    warn(messageOrError: unknown, meta?: unknown): void;
    debug(messageOrError: unknown, meta?: unknown): void;
    flush(): Promise<void>;
}

export const logger: Logger = {
    info: (msg: unknown, meta?: unknown) => log("info", msg, meta),
    error: (msg: unknown, meta?: unknown) => log("error", msg, meta),
    warn: (msg: unknown, meta?: unknown) => log("warn", msg, meta),
    debug: (msg: unknown, meta?: unknown) => log("debug", msg, meta),
    flush: flushStreams,
};
