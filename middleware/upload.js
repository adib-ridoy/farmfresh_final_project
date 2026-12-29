import multer from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const productUpload = multer({
  storage: multer.diskStorage({
    destination: "public/uploads/",
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      callback(null, `${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
    const allowedExtensions = new Set([".jpg", ".jpeg", ".png", ".webp"]);
    const extension = path.extname(file.originalname).toLowerCase();

    if (
      !allowedMimeTypes.has(file.mimetype) ||
      !allowedExtensions.has(extension)
    ) {
      return callback(
        new multer.MulterError("LIMIT_UNEXPECTED_FILE", "image_file"),
      );
    }
    callback(null, true);
  },
});
