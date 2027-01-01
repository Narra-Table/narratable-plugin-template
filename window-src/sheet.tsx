import { createDoormakerRoot, createWorkerGuestTransport } from 'doormaker';
import { SheetApp } from './SheetApp';

const root = createDoormakerRoot(createWorkerGuestTransport());
root.render(<SheetApp />);
