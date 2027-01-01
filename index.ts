import express from "express";
import path from 'path';
import fs from 'fs';
import dotenv from "dotenv";
import cors from "cors";
import cookieParser from "cookie-parser";

import { errorHandler, defaultEmptyBody } from './middleware/errorHandler';
import { redirectWwwToApex, redirectHerokuappToCanonical, mountSiteRouting } from './middleware/siteRouting';
import users from './routes/users';
import sections from './routes/sections';
import movements from './routes/movements';
import variations from './routes/variations';
import splits from './routes/splits';
import workoutSessions from './routes/workoutSessions';
import sets from './routes/sets';
import history from './routes/history';
import plans from './routes/plans';
import auth from './routes/auth';
import bodyWeight from './routes/bodyWeight';
import habits from './routes/habits';
import nutrition from './routes/nutrition';
import chat from './routes/chat';
import feedback from './routes/feedback';
import uiFeedback from './routes/uiFeedback';
import feedbackAttachments from './routes/feedbackAttachments';
import apiV1 from './routes/apiV1';
import flags from './routes/flags';
import usage from './routes/usage';
import admin from './routes/admin';
import { installRunLifecycle } from './services/agent/runs';

dotenv.config();

const app = express();
const clientBuildDir = path.join(__dirname, "..", "client", "build");
const nextBuildDir = path.join(__dirname, "..", "app", "dist");
// Ahead of everything else so a www.peakhq.me request never reaches static
// files, cookies, or CORS under the wrong origin.
app.use(redirectWwwToApex);
app.use(redirectHerokuappToCanonical);
// Chat messages can carry base64-encoded image attachments (downscaled to a
// max-1024px JPEG client-side), which exceed express.json's default 100kb limit.
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false, limit: '10mb' }));
app.use(defaultEmptyBody);
app.use(cookieParser());
app.use(cors({
    credentials: true,
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
    optionsSuccessStatus: 200
}))
app.use(express.static(clientBuildDir))
// The Expo web build is served under /next with an SPA fallback; a missing build is skipped.
if (fs.existsSync(path.join(nextBuildDir, "index.html"))) {
    app.use("/next", express.static(nextBuildDir));
    app.get(/^\/next(\/|$)/, (req, res) => {
        res.sendFile(path.join(nextBuildDir, "index.html"));
    });
}

app.use('/api/auth', auth);
app.use('/api/users', users);
app.use('/api/sections', sections);
app.use('/api/movements', movements);
app.use('/api/variations', variations);
app.use('/api/splits', splits);
app.use('/api/workouts', workoutSessions);
app.use('/api/sets', sets);
app.use('/api/history', history);
app.use('/api/plans', plans);
app.use('/api/body-weight', bodyWeight);
app.use('/api/habits', habits);
app.use('/api/nutrition', nutrition);
app.use('/api/chat', chat);
// Mounted ahead of the authenticated /api/feedback router so GitHub's image
// proxy can fetch a screenshot by its unguessable token with no auth.
app.use('/api/feedback/attachments', feedbackAttachments);
app.use('/api/feedback', feedback);
app.use('/api/ui-feedback', uiFeedback);
app.use('/api/v1', apiV1);
app.use('/api/flags', flags);
app.use('/api/usage', usage);
app.use('/api/admin', admin);

app.get('/api', (req, res) => {
    res.send("running");
})

mountSiteRouting(app, clientBuildDir);
app.use(errorHandler);

const port = process.env.PORT || 4000;
app.listen(port, () => {
    console.log(`[server]: Server running on port ${port}`)
    installRunLifecycle();
})
