import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ASSESSMENT_QUESTIONS, type AssessmentAnswers, validateAssessmentAnswers } from '../utils/relationshipAssessment.ts';
import { getLocalizedAssessmentQuestions } from '../utils/assessmentTranslations.ts';
import { useLocale } from '../i18n/LocaleProvider.tsx';
import { hasSession } from '../utils/sessionProbe.ts';

const emptyAnswers: AssessmentAnswers = {};

export const RelationshipAssessmentPanel: React.FC = () => {
  const { t, locale } = useLocale();
  const questions = useMemo(() => getLocalizedAssessmentQuestions(locale), [locale]);
  const [answers, setAnswers] = useState<AssessmentAnswers>(emptyAnswers);
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'login' | 'error'>('loading');
  const [note, setNote] = useState('');
  const answersEditedRef = useRef(false);
  const complete = useMemo(
    () => questions.every(question => Boolean(answers[question.id])),
    [answers, questions]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!await hasSession()) {
        if (!cancelled) setStatus('ready');
        return;
      }
      if (cancelled) return;
      fetch('/api/assessment', { credentials: 'include' })
      .then(async response => {
        if (response.status === 401) {
          if (!cancelled) setStatus('ready');
          return null;
        }
        if (response.status === 402) {
          if (!cancelled) {
            setStatus('ready');
            setNote(t('trialExpiredTest'));
          }
          return null;
        }
        if (!response.ok) throw new Error(t('loadSavedAnswersError'));
        return response.json();
      })
      .then(data => {
        if (cancelled) return;
        const savedAnswers: unknown = data?.assessment?.answers;
        if (validateAssessmentAnswers(savedAnswers)) {
          // Do not let a slow initial load overwrite edits made while it was in flight.
          if (!answersEditedRef.current) {
            setAnswers(savedAnswers);
            setStatus('saved');
            setNote(t('loadedSavedAnswers'));
          } else {
            // A valid response arrived after the user started editing. Keep their
            // answers and only clear the initial loading state; don't interrupt a save.
            setStatus(current => current === 'loading' ? 'ready' : current);
          }
        } else {
          // Ignore stale, partial, or unexpected server data rather than counting
          // unknown fields as completed answers or presenting invalid choices.
          setStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('ready');
          setNote(t('serverProfileUnavailable'));
        }
      });
    })();
    return () => { cancelled = true; };
  }, []);

  const save = async () => {
    if (!complete) {
      setNote(t('answerEveryQuestion'));
      return;
    }
    answersEditedRef.current = true;
    setStatus('saving');
    setNote('');
    try {
      const response = await fetch('/api/assessment', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers })
      });
      if (response.status === 401) {
        setStatus('login');
        setNote(t('loginToSaveAssessment'));
        return;
      }
      if (response.status === 402) {
        setStatus('error');
        setNote(t('premiumSaveAssessment'));
        return;
      }
      if (!response.ok) throw new Error(t('saveAnswersError'));
      setStatus('saved');
      setNote(t('answersSaved'));
    } catch {
      setStatus('error');
      setNote(t('saveAnswersError'));
    }
  };

  return (
    <section aria-busy={status === 'loading' || status === 'saving'} className="vow-screen mb-5 rounded-3xl border border-rose-500/20 bg-stone-900/80 p-4 sm:p-5">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] uppercase tracking-[0.2em] text-rose-300">{t('valuesTestEyebrow')}</p>
          <h3 className="mt-1 text-lg font-bold text-white">{t('compatibilityImportant')}</h3>
        </div>
        <span role="progressbar" aria-label={t('compatibilityImportant')} aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={questions.filter(question => Boolean(answers[question.id])).length} className="rounded-full border border-white/10 px-2 py-1 text-[10px] text-stone-400">{questions.filter(question => Boolean(answers[question.id])).length}/{questions.length}</span>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-stone-400">
        {t('valuesTestDescription')}
      </p>
      <div className="space-y-4">
        {questions.map((question, index) => (
          <fieldset key={question.id} disabled={status === 'saving'} className="rounded-2xl border border-white/5 bg-stone-950/60 p-3 disabled:opacity-70">
            <legend className="max-w-full px-1 text-[10px] uppercase tracking-wider text-rose-300">
              <span className="block">{index + 1}. {question.category}</span>
              <span className="mt-1 block text-sm font-medium normal-case tracking-normal text-stone-100">{question.prompt}</span>
            </legend>
            <div className="space-y-2">
              {question.options.map(option => (
                <label key={option.value} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-2.5 text-xs transition-colors ${answers[question.id] === option.value ? 'border-rose-500/60 bg-rose-950/40 text-white' : 'border-white/5 text-stone-300 hover:border-white/20'}`}>
                  <input
                    type="radio"
                    name={question.id}
                    value={option.value}
                    checked={answers[question.id] === option.value}
                    onChange={() => {
                      answersEditedRef.current = true;
                      setAnswers(current => ({ ...current, [question.id]: option.value }));
                    }}
                    className="mt-0.5 min-h-5 min-w-5 accent-rose-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <button type="button" onClick={() => void save()} disabled={!complete || status === 'saving'} className="w-full min-h-11 rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300 disabled:cursor-not-allowed disabled:opacity-40">
          {status === 'saving' ? t('savingAnswers') : t('saveAndUseTest')}
        </button>
        {note && <p role="status" aria-live="polite" aria-atomic="true" className="text-xs leading-relaxed text-stone-300">{note}</p>}
        {status === 'saved' && <p className="text-[10px] text-emerald-300">{t('savedOnServer')}</p>}
      </div>
    </section>
  );
};
