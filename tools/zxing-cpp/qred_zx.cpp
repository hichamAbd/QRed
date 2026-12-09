// QRed's bridge to zxing-cpp (WebAssembly): read codes from a gray image, answer as JSON.
#include "ReadBarcode.h"
#include <cstdio>
#include <cstdlib>
#include <string>

using namespace ZXing;

static std::string out;

static void esc(std::string& o, const std::string& s)
{
	o += '"';
	for (unsigned char c : s) {
		if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
		else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
		else o += (char)c;
	}
	o += '"';
}

extern "C" {

// single thread, module lives as long as the page: thread_local destructors never need to run
int __cxa_thread_atexit(void (*)(void*), void*, void*) { return 0; }

__attribute__((export_name("zx_malloc"))) void* zx_malloc(int n) { return malloc(n); }
__attribute__((export_name("zx_free"))) void zx_free(void* p) { free(p); }

// flags: 1 try harder, 2 try rotate, 4 try invert, 8 try downscale, 16 pure, 32 denoise, 64 EAN add-ons;
// bits 8-9: binarizer (0 local average, 1 global histogram, 2 fixed threshold)
__attribute__((export_name("zx_read"))) const char* zx_read(const uint8_t* img, int w, int h, int flags, int maxSymbols, const char* formats)
{
	try {
		ReaderOptions o;
		o.setTryHarder(flags & 1).setTryRotate(flags & 2).setTryInvert(flags & 4).setTryDownscale(flags & 8);
		o.setIsPure(flags & 16).setTryDenoise(flags & 32);
		o.setBinarizer(Binarizer((flags >> 8) & 3));
		o.setMaxNumberOfSymbols(maxSymbols);
		o.setTextMode(TextMode::Plain);
		o.setEanAddOnSymbol(flags & 64 ? EanAddOnSymbol::Read : EanAddOnSymbol::Ignore);
		if (formats && *formats) o.setFormats(BarcodeFormats(std::string_view(formats)));
		auto res = ReadBarcodes(ImageView(img, w, h, ImageFormat::Lum), o);
		out = "[";
		bool first = true;
		for (auto& b : res) {
			if (!b.isValid()) continue;
			if (!first) out += ',';
			first = false;
			out += "{\"f\":"; esc(out, ToString(b.format()));
			out += ",\"t\":"; esc(out, b.text());
			if (auto hri = b.text(TextMode::HRI); hri != b.text()) { out += ",\"h\":"; esc(out, hri); }
			if (auto e = b.extra(BarcodeExtra::UPCE); !e.empty()) { out += ",\"e\":"; esc(out, e); }
			out += ",\"id\":"; esc(out, b.symbologyIdentifier());
			out += ",\"p\":[";
			auto& p = b.position();
			for (int i = 0; i < 4; i++) { if (i) out += ','; out += std::to_string(p[i].x) + ',' + std::to_string(p[i].y); }
			out += "],\"r\":" + std::to_string(b.rotation());
			out += ",\"inv\":"; out += b.isInverted() ? "1" : "0";
			out += ",\"lines\":" + std::to_string(b.lineCount());
			out += '}';
		}
		out += ']';
	} catch (std::exception& e) {
		out = "{\"error\":"; esc(out, e.what()); out += '}';
	} catch (...) {
		out = "{\"error\":\"unknown\"}";
	}
	return out.c_str();
}

}
