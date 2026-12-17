import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type {
  AssignmentEvaluationResult,
  AssignmentQuestionItem,
  GoalPlannerState,
  PlannerLevel,
} from '../../backend/src/services/goalPlannerEngine.ts';

export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  authProvider: text('auth_provider').notNull().default('email'),
  fullName: text('full_name').notNull().default('MEDHYX Learner'),
  college: text('college').default(''),
  course: text('course').default(''),
  yearOfStudy: text('year_of_study').default(''),
  interests: jsonb('interests').$type<string[]>().notNull().default([]),
  preferredGoals: jsonb('preferred_goals').$type<string[]>().notNull().default([]),
  studyStreak: integer('study_streak').notNull().default(0),
  lastActiveDate: text('last_active_date'),
  settings: jsonb('settings')
    .$type<{
      reducedMotion?: boolean;
      dailyTargetMinutes?: number;
      aiDepth?: 'concise' | 'balanced' | 'deep';
      emailReminders?: boolean;
      learningPreferences?: {
        style: string;
        language: string;
        extraMethods: string[];
        updatedAt?: string;
      };
    }>()
    .notNull()
    .default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  code: text('code').default(''),
  description: text('description').default(''),
  difficulty: text('difficulty').notNull().default('intermediate'),
  targetHours: real('target_hours').notNull().default(10),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const learningGoals = pgTable('learning_goals', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  goalType: text('goal_type').notNull().default('metric'), // 'metric' | 'roadmap'
  currentValue: integer('current_value').notNull().default(0),
  targetValue: integer('target_value').notNull().default(5),
  unit: text('unit').notNull().default('concepts'),
  targetDays: integer('target_days').notNull().default(30),
  learningTarget: text('learning_target').default('Core Mastery & Practice'),
  status: text('status').notNull().default('in_progress'),
  currentLevelIdx: integer('current_level_idx').notNull().default(0),
  startDate: text('start_date'),
  milestones: jsonb('milestones')
    .$type<
      Array<
        Partial<PlannerLevel> & {
          num: string;
          topic: string;
          objectives: string;
          concepts: string[];
          estTime: string;
          completed?: boolean;
        }
      >
    >()
    .notNull()
    .default([]),
  plannerData: jsonb('planner_data').$type<GoalPlannerState | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const goalAssignments = pgTable('goal_assignments', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  goalId: integer('goal_id')
    .references(() => learningGoals.id, { onDelete: 'cascade' })
    .notNull(),
  levelIdx: integer('level_idx').notNull(),
  isRetake: boolean('is_retake').notNull().default(false),
  isFinalLevel: boolean('is_final_level').notNull().default(false),
  status: text('status').notNull().default('in_progress'), // 'in_progress' | 'completed'
  questions: jsonb('questions').$type<AssignmentQuestionItem[]>().notNull().default([]),
  answers: jsonb('answers').$type<Record<string, number>>().notNull().default({}),
  priorPassedTopicScores: jsonb('prior_passed_topic_scores')
    .$type<Record<string, { correctCount: number; totalCount: number; scorePercent: number }>>()
    .notNull()
    .default({}),
  currentSitting: integer('current_sitting').notNull().default(0),
  evaluation: jsonb('evaluation').$type<AssignmentEvaluationResult | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const studySessions = pgTable('study_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull().default('General'),
  topic: text('topic').notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  focusScore: integer('focus_score').notNull().default(80),
  notes: text('notes').default(''),
  sessionDate: text('session_date').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const learningProgress = pgTable('learning_progress', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull().default('General'),
  topic: text('topic').notNull(),
  masteryPercent: real('mastery_percent').notNull().default(0),
  totalMinutes: integer('total_minutes').notNull().default(0),
  sessionsCount: integer('sessions_count').notNull().default(0),
  quizzesTaken: integer('quizzes_taken').notNull().default(0),
  averageScore: real('average_score').notNull().default(0),
  lastStudiedAt: timestamp('last_studied_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const quizAttempts = pgTable('quiz_attempts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull(),
  topic: text('topic').notNull(),
  difficulty: text('difficulty').notNull().default('intermediate'),
  totalQuestions: integer('total_questions').notNull().default(5),
  correctCount: integer('correct_count').notNull().default(0),
  scorePercent: real('score_percent').notNull().default(0),
  status: text('status').notNull().default('in_progress'), // 'in_progress' | 'completed'
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const quizQuestions = pgTable('quiz_questions', {
  id: serial('id').primaryKey(),
  attemptId: integer('attempt_id')
    .references(() => quizAttempts.id, { onDelete: 'cascade' })
    .notNull(),
  questionIndex: integer('question_index').notNull(),
  questionText: text('question_text').notNull(),
  options: jsonb('options').$type<string[]>().notNull(),
  correctIndex: integer('correct_index').notNull(),
  explanation: text('explanation').notNull(),
});

export const quizAnswers = pgTable('quiz_answers', {
  id: serial('id').primaryKey(),
  attemptId: integer('attempt_id')
    .references(() => quizAttempts.id, { onDelete: 'cascade' })
    .notNull(),
  questionId: integer('question_id')
    .references(() => quizQuestions.id, { onDelete: 'cascade' })
    .notNull(),
  selectedIndex: integer('selected_index').notNull(),
  isCorrect: boolean('is_correct').notNull().default(false),
  answeredAt: timestamp('answered_at').defaultNow().notNull(),
});

export const retentionRecords = pgTable('retention_records', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull().default('General'),
  topic: text('topic').notNull(),
  initialRetention: real('initial_retention').notNull().default(85), // R0 (0-100)
  stabilityDays: real('stability_days').notNull().default(3.0), // S (days)
  lastReviewedAt: timestamp('last_reviewed_at').defaultNow().notNull(),
  reviewCount: integer('review_count').notNull().default(1),
  lastScore: real('last_score').notNull().default(80),
  nextReviewAt: timestamp('next_review_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const revisionSchedule = pgTable('revision_schedule', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  retentionRecordId: integer('retention_record_id').references(() => retentionRecords.id, {
    onDelete: 'set null',
  }),
  subjectName: text('subject_name').notNull().default('General'),
  topic: text('topic').notNull(),
  scheduledFor: timestamp('scheduled_for').notNull(),
  priority: text('priority').notNull().default('medium'), // 'high' | 'medium' | 'low'
  status: text('status').notNull().default('pending'), // 'pending' | 'completed' | 'skipped'
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const chatConversations = pgTable('chat_conversations', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  subjectName: text('subject_name').default('General'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const chatMessages = pgTable('chat_messages', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id')
    .references(() => chatConversations.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(), // 'user' | 'assistant'
  content: text('content').notNull(),
  attachments: jsonb('attachments')
    .$type<
      Array<{
        name: string;
        kind: string;
        size?: number;
        pageCount?: number;
        isLongDocument?: boolean;
        topicsOutline?: string[];
        extractedText?: string;
      }>
    >()
    .notNull()
    .default([]),
  youtubeVideos: jsonb('youtube_videos')
    .$type<
      Array<{
        title: string;
        channel: string;
        url: string;
        isSearchFallback?: boolean;
      }>
    >()
    .notNull()
    .default([]),
  webResources: jsonb('web_resources')
    .$type<
      Array<{
        site: string;
        title: string;
        description: string;
        url: string;
      }>
    >()
    .notNull()
    .default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const flashcards = pgTable('flashcards', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull().default('General'),
  topic: text('topic').notNull(),
  front: text('front').notNull(),
  back: text('back').notNull(),
  confidence: integer('confidence').notNull().default(3), // 1..5
  reviewCount: integer('review_count').notNull().default(0),
  nextReviewAt: timestamp('next_review_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const studentNotes = pgTable('student_notes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subjectName: text('subject_name').notNull().default('General'),
  title: text('title').notNull(),
  topic: text('topic').default(''),
  content: text('content').notNull(),
  aiSummary: text('ai_summary').default(''),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const aiRecommendations = pgTable('ai_recommendations', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  category: text('category').notNull().default('study_plan'),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  priority: text('priority').notNull().default('medium'),
  basis: text('basis').default(''),
  dismissed: boolean('dismissed').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  type: text('type').notNull().default('revision'),
  title: text('title').notNull(),
  message: text('message').notNull(),
  isRead: boolean('is_read').notNull().default(false),
  scheduledFor: timestamp('scheduled_for').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
