# Спринт 60/100 м — Рамир и Миша

В T3 открой закреплённый проект **«Лёгкая атлетика · 60–100 м»**. Для записей после манежа есть закреплённый дневник тренировок. В новом чате этого проекта также доступны [профиль Рамира](athletes/athlete-a/profile.md), [план](plans/ramir-60-100.md), [журнал](sessions/athlete-a/) и [разборы видео](reviews/athlete-a/).

**Сайт для телефона: https://ramchike.github.io/athletics-reviews/**

**Рамир, план на 60–100 м от 26 ноября.** Около восьми занятий, 60 м ≈ 7,4 с вручную; в октябрьском чате сообщён общий ориентир 100 м — 13,1 вручную. Основной манеж по воскресеньям, иногда есть второй беговой день. У Миши отдельные записи.

- [Что делать в манеже и дома, как выбрать ногу в колодках](plans/ramir-60-100.md)
- [Как самому разобрать старт по видео и каким линиям доверять](reviews/athlete-a/2026-11-26-video-feedback.md)
- [Сравнение научных источников и тренерских школ](docs/sprint-evidence-2026-11.md) · [25 видео с таймкодами](docs/sprint-videos-2026-11.md)
- [Какие ошибки были в ответах и как проверены три навыка агента](docs/sprint-agent-eval-2026-11.md)
- На рабочей машине подборка обсуждений, местные копии и материалы из соседних проектов находятся в `local/history/index.md`.


| Что | Где |
| --- | --- |
| Как бежать быстрее: маршрут и честные ожидания | [docs/roadmap.md](docs/roadmap.md) |
| Техника по фазам: как правильно, самые дорогие ошибки | [docs/technique.md](docs/technique.md) |
| Последний разбор видео (вердикты 🟢/🔴/⚪) | [reviews/cards.json](reviews/cards.json), [на сайте](https://ramchike.github.io/athletics-reviews/#/review) |
| Этапы, упражнения (EN/RU), тренировки | [plans/programme.json](plans/programme.json), [на сайте](https://ramchike.github.io/athletics-reviews/) |
| Журнал занятий | [sessions/](sessions/) |
| Разряды, соревнования, исходный большой отчёт | [docs/report.md](docs/report.md), [docs/competitions.md](docs/competitions.md) |
| Что раздражало в прошлых разборах | [docs/feedback.md](docs/feedback.md) |
| Исследования и источники | [docs/start-research.md](docs/start-research.md), [docs/start-sources.md](docs/start-sources.md), [docs/sources.md](docs/sources.md) |

## Как пользоваться с агентом (Codex / Claude Code)

Открыть эту папку и писать обычными словами. Скиллы подхватываются сами: `.agents/skills/` (Codex), `.claude/skills/` (Claude Code, ссылка на ту же папку).

- **sprint-coach** — «Я Рамир, завтра манеж. Что делаем?», «Запиши тренировку: …».
- **sprint-video-review** — «Вот папка с видео: <ссылка на Google Drive>. Разбери старты Миши».
- **sprint-research** — «Пересерчи, как правильно делать B-skip».

## Видео

Оригиналы лежат на Google Drive (папка открыта по ссылке). Агент их не скачивает. `scripts/drive.py` показывает список файлов, `scripts/stream_frames.py --drive <id>` достаёт нужные кадры по HTTP Range в локальную `media/` (не в git). Выбранные размеченные кадры для сайта — в `reviews/assets/`.

```sh
uv venv -p 3.12 ~/.cache/athletics-py && uv pip install -p ~/.cache/athletics-py -r requirements.txt
~/.cache/athletics-py/bin/python scripts/drive.py <ссылка-на-папку>
~/.cache/athletics-py/bin/python scripts/stream_frames.py --drive <id> --out media/<имя> --count 16
```

## Сайт

`website/` (React + Vite). Собирается и публикуется GitHub Actions при каждом push в `main`. Локально: `npm --prefix website ci && npm --prefix website run dev`.
