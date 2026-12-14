require("dotenv").config();

const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { MongoClient } = require("mongodb");

const PORT = Number(process.env.PORT || 4174);
const HOST = process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
const DATABASE_NAME = process.env.MONGODB_DB || "deplorix_payment";
const COLLECTION_NAME = "payments";
const UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024;
const TOKEN_LIFETIME_SECONDS = 8 * 60 * 60;

const requiredEnvironment = [
  "MONGODB_URI",
  "SESSION_SECRET",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET"
];
const missingEnvironment = requiredEnvironment.filter((name) => !process.env[name]);
if (missingEnvironment.length) {
  console.error(`Setup required: missing ${missingEnvironment.join(", ")}. Run .\\setup.ps1 and enter your MongoDB and payment settings.`);
  process.exit(1);
}
if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 12) {
  console.error("Setup required: ADMIN_PASSWORD must be at least 12 characters.");
  process.exit(1);
}
if (process.env.SESSION_SECRET.length < 32) {
  console.error("Setup required: SESSION_SECRET must be at least 32 characters.");
  process.exit(1);
}

if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(process.env.RAZORPAY_KEY_ID)) {
  console.error("Setup required: RAZORPAY_KEY_ID must be a Razorpay test or live Key ID.");
  process.exit(1);
}
if (process.env.RAZORPAY_KEY_SECRET.startsWith("replace-")) {
  console.error("Setup required: replace the example RAZORPAY_KEY_SECRET with the secret from Razorpay Dashboard.");
  process.exit(1);
}

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const staticFile = (name) => path.join(__dirname, name);

app.disable("x-powered-by");
if (isProduction || process.env.VERCEL) {
  app.set("trust proxy", 1);
}
app.use(helmet({
  contentSecurityPolicy: isProduction ? {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://checkout.razorpay.com"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https://*.razorpay.com"],
      connectSrc: ["'self'", "https://api.razorpay.com", "https://*.razorpay.com"],
      frameSrc: ["https://*.razorpay.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  } : false
}));
app.use(express.json({ limit: "8mb", type: "application/json" }));

const client = new MongoClient(process.env.MONGODB_URI, {
  serverSelectionTimeoutMS: 8000,
  connectTimeoutMS: 8000
});
let payments;
let paymentLinks;
let settings;
let databaseReadyPromise;

async function ensureDatabase() {
  if (!databaseReadyPromise) {
    databaseReadyPromise = (async () => {
      await client.connect();
      payments = client.db(DATABASE_NAME).collection(COLLECTION_NAME);
      await payments.createIndex({ id: 1 }, { unique: true });
      await payments.createIndex({ razorpayOrderId: 1 }, { unique: true, sparse: true });
      await payments.createIndex({ razorpayPaymentId: 1 }, { unique: true, sparse: true });
      await payments.createIndex({ submittedAt: -1 });
      paymentLinks = client.db(DATABASE_NAME).collection("payment_links");
      await paymentLinks.createIndex({ id: 1 }, { unique: true });
      await paymentLinks.createIndex({ tokenHash: 1 }, { unique: true });
      settings = client.db(DATABASE_NAME).collection("settings");
    })().catch((error) => {
      databaseReadyPromise = undefined;
      throw error;
    });
  }
  await databaseReadyPromise;
}

app.use("/api", async (req, res, next) => {
  try {
    await ensureDatabase();
    next();
  } catch (error) {
    console.error("MongoDB connection failed:", error);
    return res.status(503).json({
      error: "Database connection failed. Check MONGODB_URI in Vercel and allow 0.0.0.0/0 in MongoDB Atlas Network Access."
    });
  }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again in 15 minutes." }
});

function signToken(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function verifyToken(token) {
  if (typeof token !== "string") return false;
  const [encoded, suppliedSignature, extra] = token.split(".");
  if (!encoded || !suppliedSignature || extra) return false;
  const expectedSignature = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(encoded).digest();
  let actualSignature;
  try {
    actualSignature = Buffer.from(suppliedSignature, "base64url");
  } catch {
    return false;
  }
  if (actualSignature.length !== expectedSignature.length || !crypto.timingSafeEqual(actualSignature, expectedSignature)) {
    return false;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return payload.role === "admin" && Number.isInteger(payload.exp) && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function requireAdmin(req, res, next) {
  const authorization = req.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!verifyToken(token)) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }
  next();
}

function readString(value, name, { required = false, max = 180 } = {}) {
  if (typeof value !== "string") {
    if (required) throw new Error(`${name} is required.`);
    return "";
  }
  const normalized = value.trim();
  if (required && !normalized) throw new Error(`${name} is required.`);
  if (normalized.length > max) throw new Error(`${name} must be ${max} characters or fewer.`);
  return normalized;
}

function readPaymentLinkToken(value) {
  const token = readString(value, "Payment link", { required: true, max: 64 });
  if (!/^[a-f\d]{64}$/i.test(token)) throw new Error("This payment link is invalid.");
  return {
    token,
    tokenHash: crypto.createHash("sha256").update(token).digest("hex")
  };
}

function readDate(value, name) {
  const date = readString(value, name, { required: true, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${name} must be a valid date.`);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${name} must be a valid date.`);
  }
  return date;
}

function readProof(dataUrl) {
  if (typeof dataUrl !== "string") throw new Error("Please upload a payment screenshot.");
  const match = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error("Screenshot must be a valid JPG, PNG or WEBP image.");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > UPLOAD_LIMIT_BYTES) {
    throw new Error("Screenshot must be 5 MB or smaller.");
  }

  const mime = match[1];
  const validSignature =
    (mime === "jpeg" && buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (mime === "png" && buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (mime === "webp" && buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP");
  if (!validSignature) throw new Error("The uploaded file does not match its image format.");
  return dataUrl;
}

function toPublicPayment(payment, includeProof = false) {
  const { _id, proofData, ...safePayment } = payment;
  return includeProof ? { ...safePayment, proofData } : safePayment;
}

function readStudentDetails(body) {
  const email = readString(body.email, "Email address", { required: true, max: 254 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");

  const phone = readString(body.phone, "Phone number", { required: true, max: 24 });
  if (!/^\+?[\d\s()-]{8,24}$/.test(phone) || phone.replace(/\D/g, "").length < 8) {
    throw new Error("Enter a valid phone number.");
  }

  const gradYear = readString(body.gradYear, "Graduation year", { required: true, max: 4 });
  if (!["2024", "2025", "2026", "2027", "2028", "2029"].includes(gradYear)) {
    throw new Error("Choose a graduation year from the available options.");
  }

  return {
    applicationId: readString(body.applicationId, "Application ID", { max: 80 }) || "Not provided",
    fullName: readString(body.fullName, "Full name", { required: true, max: 120 }),
    email,
    phone,
    dob: readDate(body.dob, "Date of birth"),
    cityState: readString(body.cityState, "City and state", { required: true, max: 120 }),
    college: readString(body.college, "College / university", { required: true, max: 180 }),
    degreeBranch: readString(body.degreeBranch, "Degree / branch", { required: true, max: 140 }),
    currentSemester: readString(body.currentSemester, "Academic status", { required: true, max: 80 }),
    gradYear,
    track: readString(body.track, "Internship track", { required: true, max: 120 }),
    batchDate: readString(body.batchDate, "Batch / start date", { required: true, max: 100 })
  };
}

async function razorpayRequest(resource, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`https://api.razorpay.com/v1${resource}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64")}`,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  } catch {
    const error = new Error("Unable to connect to Razorpay. Check the server's internet connection and try again.");
    error.name = "RazorpayNetworkError";
    throw error;
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error?.description || "Razorpay rejected the request.");
    error.name = "RazorpayApiError";
    error.status = response.status;
    throw error;
  }
  return result;
}

function isValidRazorpaySignature(orderId, paymentId, signature) {
  if (typeof signature !== "string" || !/^[a-f\d]{64}$/i.test(signature)) return false;
  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function checkoutResponse(payment, orderId, student) {
  return {
    submissionId: payment.id,
    orderId,
    amount: payment.amount * 100,
    currency: "INR",
    keyId: process.env.RAZORPAY_KEY_ID,
    organizationName: process.env.ORGANIZATION_NAME || "DeploriX Technologies",
    student: { name: student.fullName, email: student.email, phone: student.phone }
  };
}

async function reusePaymentLinkOrder(link, student, res) {
  if (!link.orderId || !link.submissionId) return false;
  const payment = await payments.findOne({ id: link.submissionId, paymentLinkId: link.id });
  if (!payment) {
    res.status(409).json({ error: "This payment link is being prepared. Please retry in a moment." });
    return true;
  }
  if (payment.paymentStatus === "Captured") {
    await paymentLinks.updateOne(
      { id: link.id, orderId: link.orderId },
      { $set: { status: "Paid", paidAt: payment.capturedAt || new Date() } }
    );
    res.status(409).json({ error: "This payment link has already been paid." });
    return true;
  }
  const update = await payments.updateOne(
    { id: payment.id, paymentStatus: { $ne: "Captured" } },
    { $set: { ...student, updatedAt: new Date() } }
  );
  if (!update.matchedCount) {
    res.status(409).json({ error: "This payment link has already been paid." });
    return true;
  }
  res.set("Cache-Control", "no-store");
  res.json(checkoutResponse(payment, link.orderId, student));
  return true;
}

async function markPaymentLinkPaid(payment) {
  const filter = {
    id: payment.paymentLinkId,
    orderId: payment.razorpayOrderId,
    submissionId: payment.id
  };
  const link = await paymentLinks.findOne(filter);
  if (!link) return false;
  if (link.status === "Paid") return true;
  const result = await paymentLinks.updateOne(
    { ...filter, status: { $ne: "Paid" } },
    { $set: { status: "Paid", paidAt: payment.capturedAt || new Date() } }
  );
  if (result.matchedCount) return true;
  const current = await paymentLinks.findOne(filter);
  return current?.status === "Paid";
}

app.get("/api/payment-links/:token", async (req, res, next) => {
  try {
    const { tokenHash } = readPaymentLinkToken(req.params.token);
    let link = await paymentLinks.findOne({ tokenHash });
    if (!link) return res.status(404).json({ error: "This payment link is invalid." });
    if (link.status === "Paid") return res.status(410).json({ error: "This payment link has already been paid." });
    if (link.status === "Processing" && !link.orderId) {
      const payment = link.submissionId
        ? await payments.findOne({ id: link.submissionId, paymentLinkId: link.id })
        : null;
      if (payment?.razorpayOrderId) {
        await paymentLinks.updateOne(
          { id: link.id, status: "Processing", submissionId: link.submissionId },
          { $set: { status: "Active", orderId: payment.razorpayOrderId } }
        );
        link = await paymentLinks.findOne({ id: link.id });
      } else {
        return res.status(409).json({ error: "This payment link is being prepared. Please retry in a moment." });
      }
    }
    res.set("Cache-Control", "no-store");
    res.json({
      amount: link.amount,
      keyId: process.env.RAZORPAY_KEY_ID,
      organizationName: process.env.ORGANIZATION_NAME || "DeploriX Technologies"
    });
  } catch (error) {
    if (error instanceof Error && !error.name.startsWith("Mongo")) {
      return res.status(400).json({ error: error.message });
    }
    next(error);
  }
});

app.post("/api/admin/payment-links", requireAdmin, async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(amount * 100)) {
      return res.status(400).json({ error: "Enter a positive whole-number amount in INR." });
    }
    const token = crypto.randomBytes(32).toString("hex");
    const paymentLink = {
      id: crypto.randomUUID(),
      tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
      amount,
      status: "Active",
      createdAt: new Date()
    };
    await paymentLinks.insertOne(paymentLink);
    res.set("Cache-Control", "no-store");
    res.status(201).json({ token, amount: paymentLink.amount, createdAt: paymentLink.createdAt });
  } catch (error) {
    next(error);
  }
});

app.post("/api/payments/order", async (req, res, next) => {
  let link;
  let payment;
  let linkClaimed = false;
  let providerOrderCreated = false;
  try {
    const body = req.body || {};
    if (body.declaration !== true) return res.status(400).json({ error: "Please confirm the payment declaration." });
    const { tokenHash } = readPaymentLinkToken(body.linkToken);
    const student = readStudentDetails(body);
    link = await paymentLinks.findOne({ tokenHash });
    if (!link) return res.status(404).json({ error: "This payment link is invalid." });
    if (link.status === "Paid") return res.status(409).json({ error: "This payment link has already been paid." });

    if (link.status === "Processing" && link.submissionId) {
      const inProgressPayment = await payments.findOne({
        id: link.submissionId,
        paymentLinkId: link.id
      });
      if (inProgressPayment?.razorpayOrderId) {
        await paymentLinks.updateOne(
          { id: link.id, status: "Processing", submissionId: link.submissionId },
          { $set: { status: "Active", orderId: inProgressPayment.razorpayOrderId } }
        );
        link = await paymentLinks.findOne({ id: link.id });
      } else {
        return res.status(409).json({ error: "This payment link is being prepared. Please retry in a moment." });
      }
    }
    if (await reusePaymentLinkOrder(link, student, res)) return;

    const submissionId = crypto.randomUUID();
    const claim = await paymentLinks.updateOne(
      { id: link.id, status: "Active", orderId: { $exists: false } },
      { $set: { status: "Processing", submissionId, orderStartingAt: new Date() } }
    );
    if (!claim.matchedCount) {
      const currentLink = await paymentLinks.findOne({ id: link.id });
      if (currentLink?.status === "Paid") {
        return res.status(409).json({ error: "This payment link has already been paid." });
      }
      if (currentLink && await reusePaymentLinkOrder(currentLink, student, res)) return;
      return res.status(409).json({ error: "This payment link is being prepared. Please retry in a moment." });
    }
    linkClaimed = true;
    payment = {
      id: submissionId,
      paymentLinkId: link.id,
      ...student,
      amount: link.amount,
      status: "Pending",
      paymentStatus: "Initializing",
      submittedAt: new Date()
    };
    await payments.insertOne(payment);

    const order = await razorpayRequest("/orders", {
      method: "POST",
      body: {
        amount: payment.amount * 100,
        currency: "INR",
        receipt: payment.id.replaceAll("-", "").slice(0, 40),
        notes: {
          applicationId: payment.applicationId,
          studentName: payment.fullName
        }
      }
    });
    providerOrderCreated = Boolean(order.id);
    if (!order.id || order.amount !== payment.amount * 100 || order.currency !== "INR") {
      const error = new Error("Razorpay returned an unexpected order response.");
      error.name = "RazorpayApiError";
      throw error;
    }
    await payments.updateOne(
      { id: payment.id },
      { $set: { razorpayOrderId: order.id, paymentStatus: "Created" } }
    );
    const linkUpdate = await paymentLinks.updateOne(
      { id: link.id, status: "Processing", submissionId: payment.id },
      { $set: { status: "Active", orderId: order.id }, $unset: { orderStartingAt: "" } }
    );
    if (!linkUpdate.matchedCount) {
      throw new Error("Checkout was created but could not be linked. Retry this payment link before paying.");
    }
    res.set("Cache-Control", "no-store");
    res.status(201).json(checkoutResponse(payment, order.id, student));
  } catch (error) {
    if (linkClaimed && !providerOrderCreated && payment) {
      await payments.updateOne(
        { id: payment.id },
        { $set: { paymentStatus: "Order Failed", orderFailureAt: new Date() } }
      );
      await paymentLinks.updateOne(
        { id: link.id, status: "Processing", submissionId: payment.id },
        { $set: { status: "Active" }, $unset: { submissionId: "", orderStartingAt: "" } }
      );
    }
    if (error instanceof Error && !error.name.startsWith("Mongo")) {
      if (error.name === "RazorpayApiError" || error.name === "RazorpayNetworkError") {
        return res.status(502).json({ error: error.message });
      }
      return res.status(400).json({ error: error.message });
    }
    next(error);
  }
});

app.post("/api/payments/status", async (req, res, next) => {
  try {
    const body = req.body || {};
    const submissionId = readString(body.submissionId, "Payment submission", { required: true, max: 80 });
    const orderId = readString(body.orderId, "Razorpay order ID", { required: true, max: 80 });
    const savedPayment = await payments.findOne({ id: submissionId, razorpayOrderId: orderId });
    if (!savedPayment) return res.status(404).json({ error: "This checkout order was not found." });

    if (savedPayment.paymentStatus === "Captured") {
      return res.json({
        captured: true,
        razorpay_payment_id: savedPayment.razorpayPaymentId,
        razorpay_order_id: orderId
      });
    }

    const result = await razorpayRequest(`/orders/${encodeURIComponent(orderId)}/payments`);
    const items = Array.isArray(result.items) ? result.items : [];
    const matchingPayments = items
      .filter((payment) =>
        payment.order_id === orderId &&
        payment.amount === savedPayment.amount * 100 &&
        payment.currency === "INR"
      )
      .sort((left, right) => (right.created_at || 0) - (left.created_at || 0));
    const capturedPayment = items.find((payment) =>
      payment.order_id === orderId &&
      payment.status === "captured" &&
      payment.captured === true &&
      payment.amount === savedPayment.amount * 100 &&
      payment.currency === "INR"
    );
    if (!capturedPayment) {
      const latestPayment = matchingPayments[0];
      return res.json({
        captured: false,
        ...(latestPayment?.status === "authorized"
          ? { authorized: true, razorpay_payment_id: latestPayment.id }
          : {}),
        ...(latestPayment?.status === "failed" ? { failed: true } : {})
      });
    }

    res.set("Cache-Control", "no-store");
    res.json({
      captured: true,
      razorpay_payment_id: capturedPayment.id,
      razorpay_order_id: orderId
    });
  } catch (error) {
    if (error instanceof Error && !error.name.startsWith("Mongo")) {
      if (error.name === "RazorpayApiError" || error.name === "RazorpayNetworkError") {
        return res.status(502).json({ error: error.message });
      }
      return res.status(400).json({ error: error.message });
    }
    next(error);
  }
});

app.post("/api/payments/verify", async (req, res, next) => {
  try {
    const body = req.body || {};
    const submissionId = readString(body.submissionId, "Payment submission", { required: true, max: 80 });
    const orderId = readString(body.razorpay_order_id, "Razorpay order ID", { required: true, max: 80 });
    const paymentId = readString(body.razorpay_payment_id, "Razorpay payment ID", { required: true, max: 80 });
    const signature = body.razorpay_signature;
    const savedPayment = await payments.findOne({ id: submissionId, razorpayOrderId: orderId });
    if (!savedPayment) return res.status(404).json({ error: "This checkout order was not found." });

    if (savedPayment.paymentStatus === "Captured") {
      if (savedPayment.razorpayPaymentId === paymentId) {
        if (!await markPaymentLinkPaid(savedPayment)) {
          return res.status(409).json({ error: "The payment was captured, but its link could not be finalized. Contact admissions before retrying." });
        }
        return res.json({ id: savedPayment.id, status: savedPayment.status, paymentStatus: savedPayment.paymentStatus, amount: savedPayment.amount });
      }
      return res.status(409).json({ error: "A different payment has already been recorded for this order." });
    }

    if (signature && !isValidRazorpaySignature(orderId, paymentId, signature)) {
      return res.status(400).json({ error: "Razorpay payment signature verification failed." });
    }

    const providerPayment = await razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`);
    if (providerPayment.order_id !== savedPayment.razorpayOrderId ||
        providerPayment.amount !== savedPayment.amount * 100 ||
        providerPayment.currency !== "INR") {
      return res.status(400).json({ error: "The Razorpay payment does not match this order and amount." });
    }
    if (providerPayment.status !== "captured" || providerPayment.captured !== true) {
      await payments.updateOne(
        { id: savedPayment.id, paymentStatus: { $ne: "Captured" } },
        { $set: { paymentStatus: providerPayment.status || "Authorized", razorpayPaymentId: paymentId } }
      );
      return res.status(409).json({
        error: "Razorpay has not captured this payment yet. Do not pay again; contact admissions with your payment ID."
      });
    }

    const proofData = body.proofData ? readProof(body.proofData) : null;
    const proofName = proofData
      ? readString(body.proofName, "Screenshot filename", { required: true, max: 180 })
      : null;
    const updateResult = await payments.updateOne(
      { id: savedPayment.id, paymentStatus: { $ne: "Captured" } },
      {
        $set: {
          paymentStatus: "Captured",
          razorpayPaymentId: paymentId,
          razorpayMethod: readString(providerPayment.method, "Payment method", { max: 32 }),
          capturedAt: providerPayment.created_at ? new Date(providerPayment.created_at * 1000) : new Date(),
          proofData,
          proofName
        }
      }
    );
    if (!updateResult.matchedCount) {
      const current = await payments.findOne({ id: savedPayment.id });
      if (current?.paymentStatus !== "Captured" || current.razorpayPaymentId !== paymentId) {
        return res.status(409).json({ error: "A different payment was recorded for this order." });
      }
    }
    if (!await markPaymentLinkPaid({
      ...savedPayment,
      razorpayOrderId: orderId,
      capturedAt: providerPayment.created_at ? new Date(providerPayment.created_at * 1000) : new Date()
    })) {
      return res.status(409).json({ error: "The payment was captured, but its link could not be finalized. Contact admissions before retrying." });
    }
    res.json({
      id: savedPayment.id,
      status: savedPayment.status,
      paymentStatus: "Captured",
      amount: savedPayment.amount,
      razorpayPaymentId: paymentId
    });
  } catch (error) {
    if (error instanceof Error && !error.name.startsWith("Mongo")) {
      if (error.name === "RazorpayApiError" || error.name === "RazorpayNetworkError") {
        return res.status(502).json({ error: error.message });
      }
      return res.status(400).json({ error: error.message });
    }
    next(error);
  }
});

function verifyAdminPasswordHash(password, adminConfig) {
  if (typeof password !== "string" || !adminConfig?.passwordHash || !adminConfig?.passwordSalt) {
    return false;
  }
  const expected = Buffer.from(adminConfig.passwordHash, "hex");
  const supplied = crypto.scryptSync(password, adminConfig.passwordSalt, expected.length);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

app.post("/api/admin/login", loginLimiter, async (req, res, next) => {
  try {
    const password = req.body?.password;
    const adminConfig = await settings.findOne({ _id: "admin" });
    let isValid = false;

    if (adminConfig?.passwordHash && adminConfig?.passwordSalt) {
      isValid = verifyAdminPasswordHash(password, adminConfig);
    } else if (process.env.ADMIN_PASSWORD) {
      const suppliedPassword = typeof password === "string" ? Buffer.from(password) : Buffer.alloc(0);
      const configuredPassword = Buffer.from(process.env.ADMIN_PASSWORD);
      isValid = suppliedPassword.length === configuredPassword.length &&
        crypto.timingSafeEqual(suppliedPassword, configuredPassword);
    } else {
      return res.status(503).json({ error: "Admin password is not configured in MongoDB." });
    }

    if (!isValid) {
      return res.status(401).json({ error: "Incorrect admin password." });
    }
    const token = signToken({
      role: "admin",
      exp: Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_SECONDS
    });
    res.set("Cache-Control", "no-store");
    res.json({ token });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/payments", requireAdmin, async (req, res, next) => {
  try {
    const result = await payments.find(
      { paymentStatus: "Captured" },
      { projection: { proofData: 0, _id: 0 } }
    )
      .sort({ submittedAt: -1 })
      .limit(300)
      .toArray();
    res.set("Cache-Control", "no-store");
    res.json({ payments: result });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/payments/:id", requireAdmin, async (req, res, next) => {
  try {
    const payment = await payments.findOne(
      { id: req.params.id, paymentStatus: "Captured" },
      { projection: { _id: 0 } }
    );
    if (!payment) return res.status(404).json({ error: "Payment submission was not found." });
    res.set("Cache-Control", "no-store");
    res.json({ payment: toPublicPayment(payment, true) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/payments/:id", requireAdmin, async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (status !== "Approved" && status !== "Rejected") {
      return res.status(400).json({ error: "Status must be Approved or Rejected." });
    }
    const result = await payments.updateOne(
      { id: req.params.id, paymentStatus: "Captured" },
      { $set: { status, reviewedAt: new Date() } }
    );
    if (!result.matchedCount) return res.status(404).json({ error: "Payment submission was not found." });
    res.json({ id: req.params.id, status });
  } catch (error) {
    next(error);
  }
});

app.use("/api", (req, res) => res.status(404).json({ error: "API endpoint was not found." }));

async function start() {
  await ensureDatabase();

  const querySuffix = (url) => (url.includes("?") ? url.slice(url.indexOf("?")) : "");

  if (isProduction) {
    app.get(["/payment.html", "/index.html"], (req, res) => res.redirect(301, `/payment${querySuffix(req.originalUrl)}`));
    app.get("/admin.html", (req, res) => res.redirect(301, `/admin${querySuffix(req.originalUrl)}`));
    app.get(["/", "/payment"], (req, res) => res.sendFile(staticFile("payment.html")));
    app.get("/admin", (req, res) => res.sendFile(staticFile("admin.html")));
    app.get(["/styles.css", "/app.js"], (req, res) => res.sendFile(staticFile(req.path.slice(1))));
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.join(__dirname, "vite.config.js"),
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use((req, res, next) => {
      if (req.method === "GET" || req.method === "HEAD") {
        const qs = querySuffix(req.url);
        if (req.path === "/payment.html" || req.path === "/index.html") {
          return res.redirect(301, `/payment${qs}`);
        }
        if (req.path === "/admin.html") {
          return res.redirect(301, `/admin${qs}`);
        }
        const cleanPath = req.path.replace(/\/+$/, "") || "/";
        if (cleanPath === "/admin") req.url = `/admin.html${qs}`;
        if (cleanPath === "/payment") req.url = `/payment.html${qs}`;
      }
      next();
    });
    app.use(vite.middlewares);
  }

  app.use(errorHandler);

  const server = app.listen(PORT, HOST, () => {
    console.log(`DeploriX payment portal listening at http://${HOST}:${PORT}`);
    console.log(`MongoDB connected; database: ${DATABASE_NAME}`);
  });
  server.on("close", () => client.close());
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error.type === "entity.too.large") return res.status(413).json({ error: "The request is too large. Upload a screenshot up to 5 MB." });
  console.error("Payment API request failed:", error);
  res.status(500).json({ error: "The request could not be completed. Please try again later." });
}

if (require.main === module) {
  start().catch(async (error) => {
    console.error("Payment portal failed to start:", error);
    await client.close().catch(() => {});
    process.exitCode = 1;
  });
} else {
  app.use(errorHandler);
}

module.exports = app;
