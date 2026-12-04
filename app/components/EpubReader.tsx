'use client';

import { useEffect, useRef, useState } from "react";
import type { Location as EpubLocation, Rendition } from "epubjs";
import { useAuth } from "../providers";

type ReaderPosition = {
  section: number;
  sectionCount: number;
  page: number;
  pageCount: number;
};

export default function EpubReader({ publicationId, title }: { publicationId: string; title: string }) {
  const { user, isLoading: isAuthLoading } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const [status, setStatus] = useState("Carregando livro...");
  const [position, setPosition] = useState<ReaderPosition | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const updateFullscreen = () => setIsFullscreen(document.fullscreenElement === containerRef.current?.parentElement);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let destroyBook = () => {};
    const controller = new AbortController();

    async function loadBook() {
      if (isAuthLoading) return;
      if (!containerRef.current) return;

      try {
        const response = await fetch(`/api/content/epub?publicationId=${encodeURIComponent(publicationId)}`, {
          headers: user ? { Authorization: `Bearer ${await user.getIdToken()}` } : {},
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`epub-http-${response.status}`);
        const data = await response.arrayBuffer();
        if (cancelled) return;

        const { default: ePub } = await import("epubjs");
        if (cancelled || !containerRef.current) return;

        const mobileLayout = window.matchMedia("(max-width: 767px)");
        const book = ePub(data);
        const rendition = book.renderTo(containerRef.current, {
          width: "100%",
          height: "100%",
          flow: mobileLayout.matches ? "scrolled-doc" : "paginated",
          spread: "none",
          resizeOnOrientationChange: true,
        });
        renditionRef.current = rendition;
        const updateFlow = (event: MediaQueryListEvent) => {
          rendition.flow(event.matches ? "scrolled-doc" : "paginated");
        };
        mobileLayout.addEventListener("change", updateFlow);
        destroyBook = () => {
          mobileLayout.removeEventListener("change", updateFlow);
          rendition.destroy();
          book.destroy();
        };
        await book.ready;
        const sectionNumbers = new Map<number, number>();
        let sectionCount = 0;
        book.spine.each((section: { index: number; linear: boolean }) => {
          if (section.linear) sectionNumbers.set(section.index, ++sectionCount);
        });
        rendition.on("relocated", (location: EpubLocation) => {
          const section = sectionNumbers.get(location.start.index);
          const sameSection = location.start.index === location.end.index;
          const page = sameSection
            ? Math.max(location.start.displayed.page, location.end.displayed.page)
            : location.start.displayed.page;
          const pageCount = sameSection
            ? Math.max(location.start.displayed.total, location.end.displayed.total, page)
            : Math.max(location.start.displayed.total, page);
          if (section !== undefined) setPosition({ section, sectionCount, page, pageCount });
        });
        await rendition.display();
        if (!cancelled) {
          setIsReady(true);
          setStatus("");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("EPUB reader failed to load", error);
        if (!cancelled) setStatus("Não foi possível abrir este EPUB.");
      }
    }

    void loadBook();
    return () => {
      cancelled = true;
      controller.abort();
      renditionRef.current = null;
      destroyBook();
    };
  }, [isAuthLoading, publicationId, user]);

  async function turnPage(direction: "prev" | "next") {
    const rendition = renditionRef.current;
    if (!rendition) return;
    try {
      await rendition[direction]();
    } catch (error) {
      console.error("EPUB page navigation failed", error);
    }
  }

  async function toggleFullscreen() {
    const reader = containerRef.current?.parentElement;
    if (!reader) return;
    try {
      if (document.fullscreenElement === reader) await document.exitFullscreen();
      else await reader.requestFullscreen();
    } catch (error) {
      console.error("EPUB fullscreen toggle failed", error);
    }
  }

  return (
    <section className={`flex h-full min-h-48 flex-col bg-panel ${isFullscreen ? "h-[100dvh] w-screen" : ""}`} aria-label={`Leitor de ${title}`}>
      <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-white/10 px-3 py-2">
        <button type="button" onClick={() => void turnPage("prev")} disabled={!isReady} aria-label="Página anterior" className="w-fit justify-self-start border border-cream/30 px-3 py-1 text-sm text-cream hover:border-gold hover:bg-gold hover:text-navy disabled:opacity-40">
          &lt;{/*<*/}
        </button>

        <div className="flex items-center gap-4 whitespace-nowrap text-xs text-cream/70 sm:gap-6" role="status">
          {position ? (
            <>
              <span className="flex items-center gap-1.5" aria-label={`Seção ${position.section} de ${position.sectionCount}`} title={`Seção ${position.section} de ${position.sectionCount}`}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4">
                  <path d="M12 7v14m0-14C9.5 5.2 6.4 4.7 3 5.5v13c3.4-.8 6.5-.3 9 1.5m0-13c2.5-1.8 5.6-2.3 9-1.5v13c-3.4-.8-6.5-.3-9 1.5" />
                </svg>
                <span>{position.section} / {position.sectionCount}</span>
              </span>
              <span className="flex items-center gap-1.5" aria-label={`Página ${position.page} de ${position.pageCount}`} title={`Página ${position.page} de ${position.pageCount}`}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4">
                  <path d="M6 3.75h8l4 4V20.25H6z" />
                  <path d="M14 3.75v4h4M9 12h6m-6 3h6" />
                </svg>
                <span>{position.page} / {position.pageCount}</span>
              </span>
            </>
          ) : status}
        </div>
        
        <div className="flex justify-self-end">
          <button type="button" onClick={() => void turnPage("next")} disabled={!isReady} aria-label="Próxima página" className="border border-cream/30 px-3 py-1 text-sm text-cream hover:border-gold hover:bg-gold hover:text-navy disabled:opacity-40">
            &gt;{/*>*/}
          </button>
          <button type="button" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? "Sair da tela inteira" : "Abrir em tela inteira"} title={isFullscreen ? "Sair da tela inteira" : "Abrir em tela inteira"} className="shrink-0 border border-cream/30 px-2 py-1 text-xs text-cream hover:border-gold hover:bg-gold hover:text-navy">
            {isFullscreen ? "🗗" : "🗖"}
          </button>
        </div>
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 bg-white" />
    </section>
  );
}