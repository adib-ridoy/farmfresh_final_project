import multer from "multer";

export function notFoundHandler(req, res) {
  res.status(404).send("Page not found");
}

export function errorHandler(error, req, res, _next) {
  if (req.file?.path) {
    import("node:fs/promises").then(({ unlink }) =>
      unlink(req.file.path).catch(() => {}),
    );
  }

  console.error("Unhandled application error:", error);

  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res
        .status(400)
        .send("Upload is too large. Maximum file size is 5 MB.");
    }
    if (error.code === "LIMIT_UNEXPECTED_FILE") {
      return res
        .status(400)
        .send("Only JPG, PNG, and WebP image uploads are allowed.");
    }
  }

  const status = error.status >= 400 && error.status < 500 ? error.status : 500;
  if (req.accepts(["html", "json"]) === "json") {
    return res.status(status).json({
      success: false,
      message: status === 500 ? "Internal server error" : error.message,
    });
  }
  return res
    .status(status)
    .send(status === 500 ? "Internal server error" : error.message);
}
