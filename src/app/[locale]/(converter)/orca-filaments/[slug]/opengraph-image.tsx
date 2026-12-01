import { ImageResponse } from "next/og";
import { cardFonts, CARD_FONT_FAMILY } from "@/lib/og-card";
import { orcaBrands, orcaMaterials, orcaCombos, resolveOrcaSlug, facetSummary } from "@/lib/orca-filaments";

// One card per filament page, instead of the site's home card on all 248 of them (Dec 2026 audit:
// near-duplicate pages that also shared one og:image). It names the page's brand or material and says
// what is on it: how many profiles, the mix, and the temperature ranges, from facetSummary(). The
// pages are English at every prefix (canonicalOnly), so the card is English too. The look is the
// site's card (app/[locale]/opengraph-image.tsx): the build plate, the four slot colours.
export const alt = "Filament profiles for Snapmaker Orca on the Snapmaker U1 — BedReady";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const revalidate = 86400;

export function generateStaticParams() {
  return [...orcaBrands(), ...orcaMaterials(), ...orcaCombos()].map((f) => ({ slug: f.slug }));
}

const range = ([lo, hi]: [number, number]) => (lo === hi ? `${lo} °C` : `${lo}–${hi} °C`);

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const r = resolveOrcaSlug(slug);
  const s = r ? facetSummary(r) : null;
  const title = r ? `${r.name} filament profiles` : "Filament profiles";
  const kind = r?.kind === "brand" ? "materials" : r?.kind === "material" ? "brands" : "profiles";
  const mix = s ? s.mix.slice(0, 4).map((m) => m.name).join(" · ") : "";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center",
          backgroundColor: "#1d1b17",
          backgroundImage: "radial-gradient(rgba(214, 178, 110, 0.16) 1px, transparent 1.5px)",
          backgroundSize: "9px 9px", padding: "80px", fontFamily: CARD_FONT_FAMILY,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div style={{ display: "flex", gap: 6 }}>
            {["#00a3d9", "#e6007e", "#ffd200", "#f4f2ec"].map((c) => (
              <div key={c} style={{ width: 10, height: 28, borderRadius: 3, background: c }} />
            ))}
          </div>
          <div style={{ display: "flex", color: "#d2cec5", fontSize: 30, fontWeight: 700 }}>Snapmaker Orca · Snapmaker U1</div>
        </div>
        <div style={{ display: "flex", color: "white", fontSize: title.length > 34 ? 64 : 80, fontWeight: 800, marginTop: 28, lineHeight: 1.05, maxWidth: 1040 }}>
          {title}
        </div>
        {s && (
          <div style={{ display: "flex", color: "#eeece6", fontSize: 38, marginTop: 18 }}>
            {`${s.count} profile${s.count === 1 ? "" : "s"} · nozzle ${range(s.nozzle)}${s.bed[1] > 0 ? ` · bed ${range(s.bed)}` : ""}`}
          </div>
        )}
        {mix && (
          <div style={{ display: "flex", color: "#c9a86a", fontSize: 28, marginTop: 14, maxWidth: 1040 }}>
            {`${kind === "profiles" ? "" : `${s!.mix.length} ${kind}: `}${mix.length > 80 ? mix.slice(0, 77) + "…" : mix}`}
          </div>
        )}
        <div style={{ display: "flex", color: "#c9a86a", fontSize: 28, marginTop: 40 }}>bedready.io</div>
      </div>
    ),
    { ...size, fonts: await cardFonts() },
  );
}
