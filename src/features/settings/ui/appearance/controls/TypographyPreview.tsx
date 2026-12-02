import type { CSSProperties } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Surface } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import {
  terminalFontFamily,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import "./TypographySamples.css";

/** Live settings specimen, using the same applied font roles as the workspace. */
export function TypographyPreview({
  kind,
  preferences: p,
}: {
  kind: "interface" | "code" | "terminal";
  preferences: AppearancePreferences;
}) {
  useLocale();
  const family = kind === "terminal" ? terminalFontFamily(p) : "";
  const fontId = kind === "interface" ? p.interfaceFont : family ? p.terminalFont : p.codeFont;
  return (
    <Surface variant="inset" as="figure" className="typography-specimen">
      <Text as="figcaption" size="caption" weight="medium" wrap="anywhere">
        {fontId === "System" ? t("System default") : fontId}
      </Text>
      {kind === "interface" && (
        <div className="font-specimen">
          <Text
            as="p"
            size="heading"
            tone="primary"
            weight="medium"
            leading="tight"
            wrap="anywhere"
          >
            {t("Agents are working, you think.")}
          </Text>
          <Text as="p" size="body" wrap="anywhere">
            Aa Bb Cc · Ğğ Üü Şş Iı İi Öö Çç · Il1 O0
          </Text>
        </div>
      )}
      {kind === "code" && (
        <pre className="code-sample" aria-label={t("Code font preview")}>
          <code>
            <span className="code-sample-line">
              <span className="code-sample-keyword">const</span>
              {" message = "}
              <span className="code-sample-string">{'"Hello, bycoda"'}</span>
              {";"}
            </span>
            <span className="code-sample-line">
              <span className="code-sample-keyword">if</span>
              {" (a !== b && x >= 0) "}
              <span className="code-sample-callable">run</span>
              {"(() => ok);"}
            </span>
            <span className="code-sample-line" data-diff="del">
              {"- return message;"}
            </span>
            <span className="code-sample-line" data-diff="add">
              {"+ return `${message}!`;"}
            </span>
          </code>
        </pre>
      )}
      {kind === "terminal" && (
        <pre
          className="terminal-sample"
          aria-label={t("Terminal font preview")}
          style={
            {
              "--terminal-specimen-font": family
                ? `${JSON.stringify(family)}, monospace`
                : undefined,
              "--terminal-specimen-size": `${p.terminalSize}px`,
              "--terminal-specimen-weight": p.terminalWeight,
              "--terminal-specimen-leading": p.terminalLineHeight,
            } as CSSProperties
          }
        >
          <code>
            {'bycoda $ echo "Hello, bycoda"\nHello, bycoda · 0123456789\nAa Bb Cc → [] {} () => !='}
          </code>
        </pre>
      )}
    </Surface>
  );
}
