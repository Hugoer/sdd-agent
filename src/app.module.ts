import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.schema.js';
import { DocumentsModule } from './documents/documents.module.js';
import { GrillModule } from './grill/grill.module.js';
import { IntakeModule } from './intake/intake.module.js';
import { LlmModule } from './llm/llm.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WebhookModule } from './webhook/webhook.module.js';
import { WorkflowModule } from './workflow/workflow.module.js';
import { WorkspaceModule } from './workspace/workspace.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    PrismaModule,
    WebhookModule,
    IntakeModule,
    LlmModule,
    WorkflowModule,
    GrillModule,
    // Spec 7: after GrillModule (plan P3: the answers block before the documents line).
    DocumentsModule,
    // Spec 8: the coding job (plan T13) and, through it, the bot's git, whose startup checks run at every start (T7).
    WorkspaceModule,
  ],
})
export class AppModule {}
