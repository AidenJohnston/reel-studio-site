# Eventually: Outshoot analytics and retention

**Status:** Eventually. Implement before serious paid acquisition and monetized scale.

## Objective

Track acquisition through first value, repeat use, payment and churn so we can identify the behavior that predicts long-term creator retention.

## North-star metric

**Weekly retained creators who complete at least one successful export.**

## Golden-moment hypotheses

- First finished export from a normal one-take recording
- Second export within 24 hours
- Two or three exports within seven days
- First client delivery

Compare these behaviors against D7 retention, D30 retention, paid conversion and exports per retained creator.

## Acquisition and ICP dimensions

Persist these from landing page through export and subscription:

- Creator type
- Monthly video volume
- Current editing workflow
- Has editor versus no editor
- Acquisition source
- Campaign
- Creative
- Landing-page variant
- App version
- Experiment variant

## Core events

`app_installed`, `onboarding_completed`, `creator_type_selected`, `monthly_video_volume_selected`, `recording_started`, `recording_completed`, `processing_completed`, `processing_failed`, `export_completed`, `export_failed`, `share_completed`, `paywall_viewed`, `trial_started`, `subscription_started`, `subscription_renewed`, `subscription_cancelled`.

Each event should include stable user/session IDs, project or recording IDs where applicable, timestamps, attribution fields and failure codes.

## Dashboards

- Acquisition quality ranked by retained exporters and paid creators
- ICP comparison by creator type and monthly volume
- Activation and time-to-first-export
- Golden-moment behavior versus D7/D30 retention
- Processing and export quality
- Monetization and cancellation reasons
- Leaky bucket from qualified acquisition to renewal

## Churn work

Separate activation churn, creation churn, value churn and subscription churn. Capture cancellation reasons such as quality, speed, missing workflow, price, low current volume and technical problems, then compare stated reasons with actual usage.

## Data quality

Version the event schema, deduplicate by event ID, validate required IDs and timestamps, reconcile billing server-side and avoid sending raw video, audio or transcript content as analytics properties.

## Delivery phases

1. Before monetized launch — identity, attribution persistence, core creation events, first-export calculations and activation dashboard.
2. At first revenue — billing reconciliation, retention cohorts, cancellation reasons, quality alerts and campaign-level retained-export reporting.
3. During optimization — experiment assignment, creator throughput reporting, payback/LTV and churn analysis.
