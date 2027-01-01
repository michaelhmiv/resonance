import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { ComponentProps } from 'react';
import type { LibraryBook, PersonalWorkMetadata } from '@resonance/core/types';
import { DataLayerProvider } from '@resonance/core/data-layer-context';
import { WordScreen as SharedWordScreen, type WordBackgroundStatus } from '@resonance/screens/word/WordScreen';
import type { TabParamList } from '../navigation/types';
import { MobileDataLayer } from '../data/mobileDataLayer';
import { getPersonalWork } from '../db/queries/libraryQueries';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  HeaderEngineDownloadPill,
  HeaderSettingsButton,
  headerChromeStyles,
} from '../components/HeaderChrome';

let CachedCatalogModal: React.ComponentType<ComponentProps<typeof import('../components/LibraryCatalogModal').LibraryCatalogModal>> | null = null;
let CachedImportModal: React.ComponentType<ComponentProps<typeof import('../components/PersonalLibraryImportModal').PersonalLibraryImportModal>> | null = null;

export function WordScreen(): ReactNode {
  const navigation = useNavigation();
  const isFocused = useIsFocused();
  const route = useRoute<RouteProp<TabParamList, 'Word'>>();
  const insets = useSafeAreaInsets();
  const dataLayer = useMemo(() => new MobileDataLayer(), []);

  // Personal library revision trigger so LibraryBrowser refreshes immediately after Stage 1 save
  const personalRevision = usePersonalLibraryStore((s) => s.libraryRevision);

  // Offline engine & Church Library catalog download state
  const catalogRevision = useOfflineEngineStore((s) => s.catalogRevision);
  const activeCatalogDownload = useOfflineEngineStore((s) => s.activeCatalogDownload);

  const [catalogVisible, setCatalogVisible] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [editingWork, setEditingWork] = useState<PersonalWorkMetadata | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [localDeepLink, setLocalDeepLink] = useState<{
    bookId: string;
    chapter?: number;
    verse?: number;
    passageId?: number;
    nonce: number;
  } | null>(null);

  // Sync incoming route params (e.g. from Patterns -> Explore Bookshelf, Journal -> Word, or BackgroundActivityBar -> Open)
  const routeParams = route.params;

  useEffect(() => {
    if (routeParams?.bookId) {
      setLocalDeepLink((prev) => ({
        bookId: routeParams.bookId!,
        chapter: routeParams.chapter,
        verse: routeParams.verse,
        passageId: routeParams.passageId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }
  }, [routeParams]);

  // Tapping the ALREADY-active Word tab resets ReadingView/Search back to browse.
  // Switching TO Word from another tab must preserve reading position.
  useEffect(() => {
    const unsub = (
      navigation as unknown as {
        addListener?: (event: string, cb: () => void) => () => void;
      }
    ).addListener?.('tabPress', () => {
      if (!navigation.isFocused()) return;
      setLocalDeepLink(null);
      setResetSignal((n) => n + 1);
    });
    return () => unsub?.();
  }, [navigation]);

  // Wire consistent Settings gear + background engine pill in React Navigation header
  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          <HeaderSettingsButton
            onPress={() => navigation.navigate('Settings' as never)}
          />
        </View>
      ),
    });
  }, [navigation]);

  // Live catalog download banner for the Word browse view.
  // Personal Library Stage 1 (loading) & Stage 2 (embedding) are shown globally
  // across all tabs by BackgroundActivityBar in RootNavigator.
  const backgroundStatus = useMemo<WordBackgroundStatus | null>(() => {
    if (activeCatalogDownload) {
      const pct =
        activeCatalogDownload.totalBytes > 0
          ? Math.min(
              100,
              Math.round(
                (activeCatalogDownload.bytesWritten /
                  activeCatalogDownload.totalBytes) *
                  100
              )
            )
          : undefined;
      return {
        label:
          activeCatalogDownload.stage === 'indexing'
            ? `Indexing ${activeCatalogDownload.label}…`
            : `Downloading ${activeCatalogDownload.label}`,
        detail:
          activeCatalogDownload.totalWorks > 1
            ? `Book ${activeCatalogDownload.currentIndex} of ${activeCatalogDownload.totalWorks} · running in background`
            : 'Running in background · tap to view',
        progressPct: pct,
        onPress: () => setCatalogVisible(true),
      };
    }

    return null;
  }, [activeCatalogDownload]);

  const handleOpenCatalog = useCallback(() => {
    setCatalogVisible(true);
  }, []);

  const handleOpenImport = useCallback(() => {
    setEditingWork(null);
    setImportModalVisible(true);
  }, []);

  const handleEditBookMetadata = useCallback((book: LibraryBook) => {
    void getPersonalWork(book.id).then((meta) => {
      if (meta) {
        setEditingWork(meta);
        setImportModalVisible(true);
      }
    });
  }, []);

  const handleCloseModal = useCallback(() => {
    setImportModalVisible(false);
    setEditingWork(null);
  }, []);

  const handleOpenBookDirect = useCallback((bookId: string) => {
    setLocalDeepLink((prev) => ({ bookId, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const handleExitReading = useCallback(() => {
    setLocalDeepLink(null);
  }, []);

  const handleOpenJournalSegment = useCallback(
    (segmentId: string) => {
      (navigation as unknown as {
        navigate: (screen: string, params?: Record<string, unknown>) => void;
      }).navigate('Journal', { focusSegmentId: segmentId });
    },
    [navigation]
  );

  return (
    <DataLayerProvider layer={dataLayer}>
      <SharedWordScreen
        onOpenSettings={() => navigation.navigate('Settings' as never)}
        hideSettingsInSubHeader
        onOpenCatalog={handleOpenCatalog}
        onOpenImport={handleOpenImport}
        onEditBookMetadata={handleEditBookMetadata}
        onOpenJournalSegment={handleOpenJournalSegment}
        libraryRevision={personalRevision + catalogRevision}
        resetSignal={resetSignal}
        backgroundStatus={backgroundStatus}
        initialBook={localDeepLink?.bookId}
        initialChapter={localDeepLink?.chapter}
        initialVerse={localDeepLink?.verse}
        initialPassageId={localDeepLink?.passageId}
        deepLinkNonce={localDeepLink?.nonce}
        onExitReading={handleExitReading}
        bottomInset={insets.bottom}
        isTabFocused={isFocused}
      />
      {catalogVisible
        ? (() => {
            if (!CachedCatalogModal) {
              CachedCatalogModal = require('../components/LibraryCatalogModal').LibraryCatalogModal;
            }
            const Comp = CachedCatalogModal!;
            return (
              <Comp
                visible={catalogVisible}
                onClose={() => setCatalogVisible(false)}
                onOpenBook={handleOpenBookDirect}
              />
            );
          })()
        : null}
      {importModalVisible
        ? (() => {
            if (!CachedImportModal) {
              CachedImportModal = require('../components/PersonalLibraryImportModal').PersonalLibraryImportModal;
            }
            const Comp = CachedImportModal!;
            return (
              <Comp
                visible={importModalVisible}
                editingWork={editingWork}
                onClose={handleCloseModal}
                onImportedBook={handleOpenBookDirect}
              />
            );
          })()
        : null}
    </DataLayerProvider>
  );
}
