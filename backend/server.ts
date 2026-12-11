import app from './app';
import dotenv from 'dotenv';
import { initScheduler } from './jobs/scheduler';

dotenv.config();

const PORT = process.env.PORT || 8000;

if (process.env.ENABLE_SCHEDULER === 'true') {
  initScheduler();
}

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
