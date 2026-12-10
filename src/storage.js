'use strict';
// Privater Speicher für Belegfotos. Fotos sind nie öffentlich abrufbar;
// nur die Admin-API liest sie nach erfolgreicher Anmeldung aus.
//   STORAGE_DRIVER=local  → Ordner auf dem Server (Standard, gut für einen Server)
//   STORAGE_DRIVER=s3     → S3-kompatibler Bucket (AWS, Cloudflare R2, Hetzner, MinIO),
//                           nötig sobald mehrere Server-Instanzen laufen
const fs = require('fs');
const path = require('path');
const config = require('./config');

function localDriver() {
  const base = path.resolve(config.storage.localDir);
  const fileFor = key => {
    const p = path.resolve(base, key);
    if (!p.startsWith(base + path.sep)) throw new Error('Ungültiger Speicherpfad');
    return p;
  };
  return {
    async put(key, buffer) {
      const p = fileFor(key);
      await fs.promises.mkdir(path.dirname(p), { recursive: true });
      await fs.promises.writeFile(p, buffer);
    },
    async get(key) {
      try { return await fs.promises.readFile(fileFor(key)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    async remove(key) {
      await fs.promises.rm(fileFor(key), { force: true });
    },
  };
}

function s3Driver() {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const c = config.storage.s3;
  if (!c.bucket) throw new Error('S3_BUCKET fehlt');
  const s3 = new S3Client({
    region: c.region,
    endpoint: c.endpoint,
    forcePathStyle: c.forcePathStyle,
    credentials: c.accessKeyId ? { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } : undefined,
  });
  return {
    async put(key, buffer, contentType = 'image/jpeg') {
      await s3.send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: buffer, ContentType: contentType }));
    },
    async get(key) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
        return Buffer.from(await r.Body.transformToByteArray());
      } catch (e) {
        if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null;
        throw e;
      }
    },
    async remove(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: c.bucket, Key: key }));
    },
  };
}

const driver = config.storage.driver === 's3' ? s3Driver() : localDriver();
// Vorschaubild liegt neben dem Foto: photos/2026/12/<id>.jpg → photos/2026/12/<id>_t.jpg
driver.thumbKey = key => key.replace(/\.jpg$/, '_t.jpg');
module.exports = driver;
