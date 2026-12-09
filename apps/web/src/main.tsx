import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createHttpApi } from './api/http';
import { createMockApi } from './api/mock';
import './style.css';

const mock = import.meta.env.VITE_MOCK === '1';
const api = mock ? createMockApi() : createHttpApi();
createRoot(document.getElementById('root')!).render(<App api={api} mock={mock} />);
