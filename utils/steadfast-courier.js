import { appConfig } from "../config/app.js";

const requestTimeoutMs = 15000;

export function isSteadfastConfigured() {
  return Boolean(appConfig.steadfastApiKey && appConfig.steadfastSecretKey);
}

async function request(path, options = {}) {
  if (!isSteadfastConfigured()) {
    const error = new Error("SteadFast API credentials are not configured");
    error.code = "STEADFAST_NOT_CONFIGURED";
    throw error;
  }

  let response;
  try {
    response = await fetch(`${appConfig.steadfastApiBaseUrl}${path}`, {
      method: options.method || "GET",
      headers: {
        "Api-Key": appConfig.steadfastApiKey,
        "Secret-Key": appConfig.steadfastSecretKey,
        "Content-Type": "application/json",
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch (cause) {
    const error = new Error(
      "SteadFast request failed before a response arrived",
    );
    error.code = "STEADFAST_NETWORK_ERROR";
    error.uncertain = options.method === "POST";
    error.cause = cause;
    throw error;
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    const error = new Error("SteadFast returned an unreadable response");
    error.code = "STEADFAST_INVALID_RESPONSE";
    error.uncertain = options.method === "POST";
    throw error;
  }

  if (!response.ok || Number(payload?.status) !== 200) {
    const error = new Error(
      typeof payload?.message === "string"
        ? payload.message.slice(0, 300)
        : `SteadFast request failed with HTTP ${response.status}`,
    );
    error.code = "STEADFAST_API_ERROR";
    error.uncertain = options.method === "POST" && response.status >= 500;
    error.httpStatus = response.status;
    throw error;
  }

  return payload;
}

export function normalizeSteadfastPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  const normalized =
    digits.startsWith("880") && digits.length === 13
      ? `0${digits.slice(3)}`
      : digits;
  if (!/^\d{11}$/.test(normalized)) {
    const error = new Error(
      "Recipient phone must contain 11 digits for SteadFast",
    );
    error.code = "STEADFAST_INVALID_PHONE";
    throw error;
  }
  return normalized;
}

export async function createSteadfastOrder(values) {
  const payload = await request("/create_order", {
    method: "POST",
    body: {
      invoice: values.invoice,
      recipient_name: values.recipientName,
      recipient_phone: normalizeSteadfastPhone(values.recipientPhone),
      recipient_address: values.recipientAddress,
      cod_amount: Number(values.codAmount),
      note: values.note || "",
    },
  });
  if (
    !payload.consignment?.consignment_id ||
    !payload.consignment?.tracking_code
  ) {
    const error = new Error(
      "SteadFast booking response is missing parcel identifiers",
    );
    error.code = "STEADFAST_INVALID_RESPONSE";
    error.uncertain = true;
    throw error;
  }
  return payload.consignment;
}

export async function getSteadfastStatusByInvoice(invoice) {
  const result = await request(
    `/status_by_invoice/${encodeURIComponent(invoice)}`,
  );
  if (typeof result.delivery_status !== "string" || !result.delivery_status) {
    const error = new Error(
      "SteadFast status response is missing delivery_status",
    );
    error.code = "STEADFAST_INVALID_RESPONSE";
    throw error;
  }
  return result.delivery_status;
}
