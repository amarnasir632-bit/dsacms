import { PutObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export function isR2Configured() {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || "").trim();
  return Boolean(accountId && accessKeyId && secretAccessKey && bucket);
}

export function getR2Client() {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("R2 credentials are not configured");
  }
  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export function getR2PublicUrl(key) {
  if (!key) throw new TypeError("key is required");
  const cleanedKey = String(key).replace(/^\/+/, "");
  const customDomain = (process.env.R2_PUBLIC_URL || process.env.R2_CUSTOM_DOMAIN || "").trim().replace(/\/+$/, "");
  if (customDomain) {
    return `${customDomain}/${cleanedKey}`;
  }
  const bucket = (process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || "").trim();
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  return `https://${bucket}.${accountId}.r2.cloudflarestorage.com/${cleanedKey}`;
}

export async function createR2UploadUrl({ key, contentType, expiresIn = 1800 }) {
  if (!key) throw new TypeError("key is required");
  const bucket = (process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || "").trim();
  if (!bucket) throw new Error("R2_BUCKET is not configured");
  const input = {
    Bucket: bucket,
    Key: key,
  };
  if (contentType) {
    input.ContentType = contentType;
  }
  return getSignedUrl(getR2Client(), new PutObjectCommand(input), {
    expiresIn,
    unhoistableHeaders: new Set(["x-amz-checksum-crc32", "x-amz-sdk-checksum-algorithm"]),
  });
}

export async function getR2ObjectStream(key) {
  if (!key) throw new TypeError("key is required");
  const bucket = (process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || "").trim();
  const client = getR2Client();
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const response = await client.send(command);
  return response.Body;
}
