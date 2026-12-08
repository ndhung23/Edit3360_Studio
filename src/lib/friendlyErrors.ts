export type ErrorContext =
  | "import_svg"
  | "import_raster"
  | "import_emb"
  | "digitize"
  | "export"
  | "ai";

/**
 * Converts technical / raw exceptions into clear, human-friendly messages
 * in Vietnamese or English so the UI never displays raw JSON, stack traces,
 * or low-level system codes.
 */
export function toFriendlyErrorMessage(
  err: unknown,
  context: ErrorContext,
  locale: "vi" | "en" = "vi"
): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();

  // If already a clean Vietnamese/English sentence without raw JSON/stack indicators, return it
  const looksTechnical =
    lower.includes("{") ||
    lower.includes("enoent") ||
    lower.includes("econnrefused") ||
    lower.includes("unexpected token") ||
    lower.includes("syntaxerror") ||
    lower.includes("typeerror") ||
    lower.includes("failed to fetch") ||
    lower.includes("ole2") ||
    lower.includes("comobject") ||
    lower.includes("powershell");

  if (!looksTechnical && raw.length > 0 && raw.length < 180) {
    // Translate common English fallback errors when locale === "vi"
    if (locale === "vi") {
      if (lower.includes("invalid svg")) {
        return "File SVG không hợp lệ hoặc bị hỏng. Vui lòng chọn file SVG khác.";
      }
      if (lower.includes("invalid .emb") || lower.includes("invalid emb")) {
        return "File .EMB không đúng định dạng hoặc bị hỏng. Vui lòng kiểm tra lại.";
      }
      if (lower.includes("not available") || lower.includes("emb_provider")) {
        return "Chưa bật cấu hình xuất file .EMB (cần Wilcom trên máy hoặc Wilcom Web API). Bạn có thể xuất .DST hoặc .PES để chạy máy thêu ngay.";
      }
      if (lower.includes("unsupported export format")) {
        return "Định dạng xuất file này chưa được hỗ trợ.";
      }
    }
    return raw;
  }

  if (lower.includes("failed to fetch") || lower.includes("econnrefused") || lower.includes("network")) {
    return locale === "vi"
      ? "Không thể kết nối tới máy chủ xử lý. Vui lòng kiểm tra lại kết nối và thử lại."
      : "Cannot connect to the server. Please check your connection and try again.";
  }

  if (lower.includes("comobject") || lower.includes("wilcom") || lower.includes("powershell")) {
    return locale === "vi"
      ? "Không thể mở phần mềm Wilcom trên máy để chuyển đổi file .EMB. Vui lòng kiểm tra lại cài đặt Wilcom hoặc dùng .DST / .PES."
      : "Could not launch Wilcom on this machine to convert .EMB. Please check your Wilcom installation or use .DST / .PES.";
  }

  if (lower.includes("ole2") || lower.includes("d0 cf 11 e0")) {
    return locale === "vi"
      ? "File .EMB không hợp lệ hoặc bị hỏng. Vui lòng thử file khác."
      : "The .EMB file appears to be invalid or corrupted.";
  }

  switch (context) {
    case "import_svg":
      return locale === "vi"
        ? "Không đọc được file SVG này. Vui lòng kiểm tra lại file."
        : "Could not read this SVG file. Please check the file and try again.";
    case "import_raster":
      return locale === "vi"
        ? "Không xử lý được ảnh này. Vui lòng thử ảnh PNG hoặc JPG khác rõ nét hơn."
        : "Could not process this image. Please try another PNG or JPG file.";
    case "import_emb":
      return locale === "vi"
        ? "Không mở được file .EMB này. Vui lòng kiểm tra lại file hoặc cấu hình."
        : "Could not open this .EMB file. Please check the file or settings.";
    case "digitize":
      return locale === "vi"
        ? "Có lỗi khi tạo mũi thêu cho hình này. Vui lòng kiểm tra lại các vùng vẽ."
        : "Could not generate stitches for this design. Please check your shapes.";
    case "export":
      return locale === "vi"
        ? "Không thể xuất file thêu lúc này. Vui lòng thử lại."
        : "Could not export the embroidery file. Please try again.";
    case "ai":
      return locale === "vi"
        ? "Dịch vụ AI tạm thời không phản hồi. Vui lòng kiểm tra lại API Key và thử lại."
        : "AI service did not respond. Please check your API key and try again.";
  }
}
