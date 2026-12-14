/**
 * Entry point for Sudoku Hint Bot
 * Sets up the HTTP server for Bot Framework
 */

import {
  CloudAdapter,
  ConfigurationBotFrameworkAuthentication,
  MemoryStorage,
  ConversationState,
  UserState,
} from 'botbuilder';
import { SudokuHintBot } from './bot.js';
import { MainDialog } from './dialogs/mainDialog.js';
import { OCRService } from './services/ocrService.js';
import { SolverService } from './services/solverService.js';
import { t } from './i18n/index.js';
import { createBotServer } from './server.js';

// Load environment variables
const PORT = Number(process.env.PORT) || 3978;
const SOLVER_API_URL = process.env.SOLVER_API_URL || 'http://localhost:3000';

// Bot Framework authentication
const botFrameworkAuth = new ConfigurationBotFrameworkAuthentication({
  MicrosoftAppId: process.env.MICROSOFT_APP_ID,
  MicrosoftAppPassword: process.env.MICROSOFT_APP_PASSWORD,
  MicrosoftAppType: process.env.MICROSOFT_APP_TYPE || 'SingleTenant',
  MicrosoftAppTenantId: process.env.MICROSOFT_APP_TENANT_ID,
});

// Create adapter
const adapter = new CloudAdapter(botFrameworkAuth);

// Error handler
adapter.onTurnError = async (context, error) => {
  console.error(`[onTurnError] unhandled error: ${error}`);
  console.error(error.stack);

  // Send error message to user
  await context.sendActivity(t('error.somethingWentWrong'));

  // Clear conversation state on error
  await conversationState.delete(context);
};

// Storage and state
const storage = new MemoryStorage();
const conversationState = new ConversationState(storage);
const userState = new UserState(storage);

// Services (OCR and the solver are both served by sudojo_api at SOLVER_API_URL;
// the OCR endpoint is unauthenticated, hence the empty token)
const ocrService = new OCRService(SOLVER_API_URL, '');
const solverService = new SolverService(SOLVER_API_URL);

// Main dialog
const mainDialog = new MainDialog(ocrService, solverService);

// Create bot
const bot = new SudokuHintBot(conversationState, userState, mainDialog);

// HTTP server: POST /api/messages for incoming activities, GET /health
const server = createBotServer({
  onMessage: (req, res) => adapter.process(req, res, context => bot.run(context)),
  health: () => ({ status: t('server.healthStatus'), name: t('server.healthName') }),
});

// Start server
server.listen(PORT, () => {
  console.log(`Sudoku Hint Bot listening on http://localhost:${PORT}`);
  console.log(`Bot endpoint: http://localhost:${PORT}/api/messages`);
});
