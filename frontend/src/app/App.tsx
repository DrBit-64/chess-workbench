import { Layout, Menu, Spin, Typography } from 'antd';
import { lazy, Suspense } from 'react';
import {
  Link,
  Route,
  Routes,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';

import { Dashboard } from './Dashboard';
import { NotFound } from './NotFound';
import './navigation.css';

const CourseCatalog = lazy(() =>
  import('./CourseCatalog').then((module) => ({
    default: module.CourseCatalog,
  })),
);
const CourseEditor = lazy(() =>
  import('./CourseEditor').then((module) => ({ default: module.CourseEditor })),
);
const SourcesPage = lazy(() =>
  import('./SourcesPage').then((module) => ({ default: module.SourcesPage })),
);
const AnalysisPage = lazy(() =>
  import('./AnalysisPage').then((module) => ({ default: module.AnalysisPage })),
);
const PdfSourcePage = lazy(() =>
  import('./PdfSourcePage').then((module) => ({
    default: module.PdfSourcePage,
  })),
);
const PdfReviewPage = lazy(() =>
  import('./PdfReviewPage').then((module) => ({
    default: module.PdfReviewPage,
  })),
);

const GameCatalog = lazy(() =>
  import('./gameNotebook/GameCatalog').then((module) => ({
    default: module.GameCatalog,
  })),
);
const PositionCatalog = lazy(() =>
  import('./gameNotebook/PositionCatalog').then((module) => ({
    default: module.PositionCatalog,
  })),
);
const GameReview = lazy(() => import('./gameNotebook/GameReviewPage'));
const BookmarkPractice = lazy(() => import('./gameNotebook/BookmarkPractice'));

const TrainingPage = lazy(() => import('./training/TrainingPage'));
const navigation = [
  { key: '/', label: <Link to="/">首页</Link> },
  { key: '/learn', label: <Link to="/learn">学习</Link> },
  { key: '/sources', label: <Link to="/sources">资料</Link> },
  { key: '/games', label: <Link to="/games">我的对局</Link> },
  { key: '/analysis', label: <Link to="/analysis">引擎</Link> },
  { key: '/practice', label: <Link to="/practice">练习</Link> },
  { key: '/repertoire', label: '个人开局库', disabled: true },
];

function AnalysisRoute() {
  const [search] = useSearchParams();
  const fen = search.get('fen') ?? undefined;
  const mode = search.get('mode') === 'play' ? 'play' : 'analysis';
  return (
    <AnalysisPage
      key={mode + (fen ?? '')}
      initialFen={fen}
      initialMode={mode}
    />
  );
}

function PdfReviewPageAdapter() {
  const { runId } = useParams<{ runId: string }>();
  if (runId === undefined) {
    return <NotFound />;
  }
  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <header className="mb-4 flex flex-wrap items-baseline gap-4">
        <h1 className="text-2xl font-semibold text-stone-900">AI 棋书审核</h1>
        <Link
          to="/sources"
          className="text-sm text-stone-600 hover:text-stone-900"
        >
          ← 返回资料
        </Link>
      </header>
      <PdfReviewPage runId={runId} />
    </div>
  );
}

export function App() {
  const location = useLocation();
  const selected =
    navigation.find(
      (item) => item.key !== '/' && location.pathname.startsWith(item.key),
    )?.key ?? '/';
  return (
    <Layout className="min-h-screen bg-stone-50">
      <Layout.Header className="workbench-header flex items-center gap-8 bg-stone-950 px-6">
        <Typography.Title
          className="m-0! whitespace-nowrap text-stone-50!"
          level={3}
        >
          ChessWorkbench
          <Link className="workbench-practice-shortcut" to="/practice">
            练习
          </Link>
        </Typography.Title>
        <Menu
          className="min-w-0 flex-1"
          theme="dark"
          mode="horizontal"
          selectedKeys={[selected]}
          items={navigation}
        />
      </Layout.Header>
      <Layout.Content>
        <Suspense
          fallback={
            <div className="grid min-h-[70vh] place-items-center">
              <Spin size="large" />
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/learn" element={<CourseCatalog />} />
            <Route path="/learn/:courseId" element={<CourseEditor />} />
            <Route path="/sources" element={<SourcesPage />} />
            <Route
              path="/sources/pdf-extractions/:runId/source"
              element={<PdfSourcePage />}
            />
            <Route
              path="/sources/pdf-extractions/:runId/review"
              element={<PdfReviewPageAdapter />}
            />
            <Route path="/games" element={<GameCatalog />} />
            <Route path="/games/positions" element={<PositionCatalog />} />
            <Route
              path="/games/positions/:bookmarkId/practice"
              element={<BookmarkPractice />}
            />
            <Route path="/games/:gameId" element={<GameReview />} />
            <Route path="/analysis" element={<AnalysisRoute />} />
            <Route path="/practice" element={<TrainingPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </Layout.Content>
    </Layout>
  );
}
