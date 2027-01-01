import { createDoormakerRoot, createWorkerGuestTransport } from 'doormaker';
import { CharacterEditorApp } from './CharacterEditorApp';

const root = createDoormakerRoot(createWorkerGuestTransport());
root.render(<CharacterEditorApp />);
