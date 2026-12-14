function validateBody(schema, { onInvalid } = {}) {
  return async (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (result.success) {
      req.body = result.data;
      return next();
    }

    const details = result.error.issues.flatMap(issue => {
      if (issue.code === "unrecognized_keys") {
        return issue.keys.map(key => ({
          field: [...issue.path, key].join("."),
          message: "Unexpected field.",
        }));
      }
      return [{ field: issue.path.join(".") || "body", message: issue.message }];
    });
    await onInvalid?.(req);
    return res.status(400).json({ error: "Invalid request body.", details });
  };
}

module.exports = validateBody;
