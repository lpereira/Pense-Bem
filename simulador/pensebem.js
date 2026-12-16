if (typeof Float32Array !== "function")
    Float32Array = Array;

var Songs = {
  Welcome: 'egage',
  GameSelected: 'egage',
  Correct: 'gCC',
  Wrong: 'ecp',
  Fail: 'egecp',
  ScoreTier0: 'ceedc',
  ScoreTier1: 'cegge',
  ScoreTier2: 'efggC',
  Winner: 'gggeCCC',
  HighBeep: ['high'],
  LowBeep: 'c',
  ErrorBeep: ['error']
};

var Som = {
  // Configurable Z8 external oscillator frequency in Hz
  // Common values: 4_000_000 (4.00 MHz ceramic resonator) or 3_579_545 (3.58 MHz NTSC)
  xtalHz: 3000000,

  audioCtx: null,
  currentNote: 0,
  isPlayingSong: false,
  shouldClearQueue: false,
  playQueue: [],
  activeTimer: null,
  activeOscillator: null,

  songFinishedCallback: function () {},
  notePlayCallback: function () {},

  RomNoteParams: {
    'c': { p: 0xEF, n: 0x4F, a440: 261.63 }, // D4 (or C4 in A440 bugfix)
    'd': { p: 0xD3, n: 0x4F, a440: 293.66 }, // E4
    'e': { p: 0xBC, n: 0x55, a440: 329.63 }, // F#4
    'f': { p: 0xB0, n: 0x5F, a440: 349.23 }, // G4
    'g': { p: 0x9D, n: 0x6A, a440: 392.00 }, // A4
    'a': { p: 0x8B, n: 0x75, a440: 440.00 }, // B4
    'b': { p: 0x7A, n: 0x80, a440: 493.88 }, // C#5
    'C': { p: 0x74, n: 0x8A, a440: 523.25 }, // D5
    'D': { p: 0x66, n: 0x90, a440: 587.33 }, // E5
    'high': { p: 0x5A, n: 0x30, a440: 1046.50 }, // short beep
    'error': { p: 0x85, n: 0x8F, a440: 740.00 } // invalid key beep
  },

  // Optional acoustic modeling of a ~25mm piezo disc inside an ABS plastic housing
  piezoFilter: true,
  outputNode: null,

  ensureAudioContext: function () {
    if (!Som.audioCtx) {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      Som.audioCtx = new AudioCtx();

      if (Som.piezoFilter) {
        // 1. High-pass roll-off: tiny piezo discs don't move air below ~380 Hz
        var highPass = Som.audioCtx.createBiquadFilter();
        highPass.type = 'highpass';
        highPass.frequency.value = 380;
        highPass.Q.value = 0.7;

        // 2. Peaking resonance: mechanical self-resonance of a ~25mm piezo element (~2.6 kHz)
        var resonance = Som.audioCtx.createBiquadFilter();
        resonance.type = 'peaking';
        resonance.frequency.value = 2600;
        resonance.Q.value = 3.2;
        resonance.gain.value = 9.0; // +9 dB "chirp" boost around 2.6 kHz

        // 3. Low-pass damping: ABS plastic grille softens harsh upper square-wave edges
        var lowPass = Som.audioCtx.createBiquadFilter();
        lowPass.type = 'lowpass';
        lowPass.frequency.value = 6500;
        lowPass.Q.value = 0.8;

        highPass.connect(resonance);
        resonance.connect(lowPass);
        lowPass.connect(Som.audioCtx.destination);

        Som.outputNode = highPass;
      } else {
        Som.outputNode = Som.audioCtx.destination;
      }
    }

    if (Som.audioCtx.state === 'suspended') {
      Som.audioCtx.resume();
    }
    return Som.audioCtx;
  },

  getToneSpec: function (noteKey) {
    var spec = Som.RomNoteParams[noteKey];
    if (!spec) return null;

    var internalClockHz = Som.xtalHz / 2;
    var periodCycles = 20 * spec.p + 28;
    var z8Freq = internalClockHz / periodCycles;
    var durationSec = spec.n / z8Freq;

    var freq = (typeof PB !== 'undefined' && PB.bugfix) ? spec.a440 : z8Freq;
    return { freq: freq, durationSec: durationSec };
  },

  lowBeep: function () {
    Som.playNote(Songs.LowBeep);
  },

  highBeep: function () {
    Som.playNote(Songs.HighBeep);
  },

  toneFinishedPlaying: function () {
    if (!Som.isPlayingSong) return;

    if (Som.currentNote >= Som.playQueue.length) {
      Som.currentNote = 0;
      Som.isPlayingSong = false;
      if (Som.shouldClearQueue) {
        Som.playQueue = [];
      }
      var done = Som.songFinishedCallback;
      Som.songFinishedCallback = function () {};
      done();
      if (typeof PB !== 'undefined' && PB.enableKeyboard) {
        PB.enableKeyboard();
      }
    } else {
      var note = Som.playQueue[Som.currentNote];
      var isLast = Som.currentNote >= Som.playQueue.length - 1;
      Som.currentNote++;
      Som.playNote(note, Som.toneFinishedPlaying);
      Som.notePlayCallback(note, isLast);
    }
  },

  playSoundQueue: function (shouldClearQueue, notePlayCallback) {
    Som.stop();
    Som.isPlayingSong = true;
    Som.currentNote = 0;
    Som.shouldClearQueue = shouldClearQueue || false;
    Som.notePlayCallback = notePlayCallback || function () {};
    if (typeof PB !== 'undefined' && PB.disableKeyboard) {
      PB.disableKeyboard();
    }
    Som.toneFinishedPlaying();
  },

  playSong: function (song, callback) {
    Som.songFinishedCallback = callback || function () {};
    Som.playQueue = Array.isArray(song) ? song.slice() : String(song).split('');
    Som.playSoundQueue(true);
  },

  stop: function () {
    if (Som.activeTimer) {
      clearTimeout(Som.activeTimer);
      Som.activeTimer = null;
    }
    if (Som.activeOscillator) {
      try {
        Som.activeOscillator.stop();
        Som.activeOscillator.disconnect();
      } catch (e) {}
      Som.activeOscillator = null;
    }
  },

  playNote: function (n, onEnded) {
    if (Array.isArray(n)) {
      n = n[0];
    }

    // Handle pause/rest ('p')
    if (n === 'p') {
      var pauseMs = ((0x70 * (20 * 0x8B + 28)) / (Som.xtalHz / 2)) * 1000;
      Som.activeTimer = setTimeout(function () {
        Som.activeTimer = null;
        if (onEnded) onEnded();
      }, pauseMs);
      return;
    }

    var tone = Som.getToneSpec(n);
    if (!tone) {
      if (onEnded) onEnded();
      return;
    }

    var ctx = Som.ensureAudioContext();
    var now = ctx.currentTime;

    var osc = ctx.createOscillator();
    var gain = ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(tone.freq, now);

    // Gentle piezo click-prevention envelope (matches your original decay curve)
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.setValueAtTime(0.18, now + tone.durationSec * 0.8);
    gain.gain.linearRampToValueAtTime(0.0001, now + tone.durationSec);

    osc.connect(gain);
    gain.connect(Som.outputNode);

    Som.activeOscillator = osc;
    osc.start(now);
    osc.stop(now + tone.durationSec);

    osc.onended = function () {
      if (Som.activeOscillator === osc) {
        Som.activeOscillator = null;
      }
      if (onEnded) onEnded();
    };
  }
};

//------------------------------------------------------------------------------
Aritmetica = {
    reset: function(possibleOperations) {
        Aritmetica.possibleOperations = possibleOperations || '+-/*';
        Aritmetica.showResultFlag = false;
        Aritmetica.showOperatorFlag = true;
        Aritmetica.numQuestions = 10;
        Display.clear();
        Som.playSong(Songs.GameSelected, Aritmetica.newGame);
    },
    newGame: function() {
        Aritmetica.points = 90;
        Aritmetica.currentQuestion = 0;
        Aritmetica.advanceQuestion();
    },
    oneLoopIteration: function() {
        if (Prompt.done) {
            Aritmetica.answerQuestion(parseInt(Prompt.getInput(), 10) == Aritmetica.answer);
        }
    },
    answerQuestion: function(correct) {
        if (correct) {
            Aritmetica.correct();
        } else {
            Aritmetica.incorrect();
        }
    },
    flashResultsAndAdvanceQuestion: function(ticks) {
        Aritmetica.showCorrectAnswer();
        Display.blinkAll();
        PB.delay(ticks || 30, function() {
            Display.clear();
            PB.delay(4, Aritmetica.advanceQuestion);
        });
    },
    incorrect: function() {
        Aritmetica.tries++;
        if (Aritmetica.tries >= 3) {
            Display.clear();
            Aritmetica.points = Math.max(0, Aritmetica.points - PB.penaltyByNumberOfTries(Aritmetica.tries, 10));
            Som.playSong(Songs.Fail, Aritmetica.flashResultsAndAdvanceQuestion);
        } else {
            Display.clear();
            Som.playSong(Songs.Wrong, function() {
                PB.delay(2, function() {
                    Aritmetica.redrawScreen();
                    if (Aritmetica.showOperatorFlag) PB.prompt(7, 3);
                });
            });
        }
    },
    correct: function() {
        Display.clear();
        Som.playSong(Songs.Correct, function() {
            Aritmetica.points = Math.max(0, Aritmetica.points - PB.penaltyByNumberOfTries(Aritmetica.tries, 10));
            Aritmetica.flashResultsAndAdvanceQuestion(10);
        });
    },
    showCorrectAnswer: function() {
        Aritmetica.redrawScreen();
        if (Aritmetica.showOperatorFlag) {
            Display.showNumberAtDigit(Aritmetica.answer, 7);
        } else {
            Aritmetica.showOperator(true);
        }
    },
    showOperator: function(force) {
        if (force || Aritmetica.showOperatorFlag) {
            Display.setSpecialDigit({
                '*': 'x',
                '/': '%',
                '+': '+',
                '-': '-'
            }[Aritmetica.operation]);
        } else {
            Display.blinkSpecialDigit('#');
        }
    },
    buttonPress: function(b) {},
    OperatorFunctionTable: {
        '+': function(a, b) {
            return ~~ (a + b);
        },
        '-': function(a, b) {
            return ~~ (a - b);
        },
        '/': function(a, b) {
            return ~~ (a / b);
        },
        '*': function(a, b) {
            return ~~ (a * b);
        }
    },
    redrawScreen: function() {
        Display.clear();
        Display.showNumberAtDigit(Aritmetica.firstDigit, 2);
        Display.showNumberAtDigit(Aritmetica.secondDigit, 4);
        if (Aritmetica.showResultFlag) Display.showNumberAtDigit(Aritmetica.answer, 7);
        Aritmetica.showOperator();
        Display.setSpecialDigit2('=');
    },
    advanceQuestion: function() {
        function isDivisionByZero() {
            return Aritmetica.operation == '/' && Aritmetica.secondDigit == 0;
        }
        function isSumOrSubtractionWithZero() {
            return (Aritmetica.operation == '+' || Aritmetica.operation == '-') && Aritmetica.secondDigit == 0;
        }
        function isDivisionOrMultiplication() {
            return Aritmetica.operation == '*' || Aritmetica.operation == '/';
        }
        function isDivisionOrMultiplicationWithOne() {
            return isDivisionOrMultiplication() && Aritmetica.secondDigit == 1;
        }
        function isZeroDividedOrMultipliedBySomething() {
            return isDivisionOrMultiplication() && Aritmetica.firstDigit == 0;
        }
        function isDivisionOrSubtractionAndResultIsLessThanOne() {
            return (Aritmetica.operation == '/' || Aritmetica.operation == '-') && Aritmetica.firstDigit < Aritmetica.secondDigit;
        }
        function isAmbiguousOperatorEquation() {
            // Reject 2 ? 2 = 4 (+ vs *) and 4 ? 2 = 2 (- vs /)
            return !Aritmetica.showOperatorFlag && Aritmetica.secondDigit === 2 &&
                   (Aritmetica.firstDigit === 2 || Aritmetica.answer === 2);
        }
        function isForbiddenCombination() {
            return isDivisionByZero() ||
                   isSumOrSubtractionWithZero() ||
                   isDivisionOrMultiplicationWithOne() ||
                   isDivisionOrSubtractionAndResultIsLessThanOne() ||
                   (Aritmetica.showResultFlag && isZeroDividedOrMultipliedBySomething()) ||
                   isAmbiguousOperatorEquation();
        }

        if (Aritmetica.currentQuestion++ >= Aritmetica.numQuestions) {
            PB.delay(10, function() {
                PB.showFinalScore(Aritmetica.points);
                Display.blinkAll();
                Som.playSong(PB.songByScore(Aritmetica.points), function() {
                    PB.delay(30, Aritmetica.newGame);
                });
            });
            return;
        }
        Aritmetica.tries = 0;

        do {
            Aritmetica.operation = Aritmetica.possibleOperations[~~ (Math.random() * Aritmetica.possibleOperations.length)];
            Aritmetica.firstDigit = ~~ (Math.random() * 99);
            Aritmetica.secondDigit = ~~ (Math.random() * 9);
        } while (isForbiddenCombination());

        if (Aritmetica.secondDigit && isDivisionOrMultiplication())
            Aritmetica.firstDigit -= Aritmetica.firstDigit % Aritmetica.secondDigit;
        Aritmetica.answer = Aritmetica.OperatorFunctionTable[Aritmetica.operation](Aritmetica.firstDigit, Aritmetica.secondDigit);
        Aritmetica.redrawScreen();
        if (Aritmetica.showOperatorFlag)
            PB.prompt(7, 3);
    }
};

//------------------------------------------------------------------------------
Adicao = {
    reset: function() {
        Aritmetica.reset('+');
    },
    oneLoopIteration: Aritmetica.oneLoopIteration,
    buttonPress: Aritmetica.buttonPress
};

//------------------------------------------------------------------------------
Subtracao = {
    reset: function() {
        Aritmetica.reset('-');
    },
    oneLoopIteration: Aritmetica.oneLoopIteration,
    buttonPress: Aritmetica.buttonPress
};

//------------------------------------------------------------------------------
Multiplicacao = {
    reset: function() {
        Aritmetica.reset('*');
    },
    oneLoopIteration: Aritmetica.oneLoopIteration,
    buttonPress: Aritmetica.buttonPress
};

//------------------------------------------------------------------------------
Divisao = {
    reset: function() {
        Aritmetica.reset('/');
    },
    oneLoopIteration: Aritmetica.oneLoopIteration,
    buttonPress: Aritmetica.buttonPress
};

//------------------------------------------------------------------------------
Operacao = {
    reset: function() {
        Aritmetica.reset();
        Aritmetica.showOperatorFlag = false;
        Aritmetica.showResultFlag = true;
    },
    oneLoopIteration: function() {},
    buttonPress: function(b) {
        switch (b) {
        case '+':
        case '-':
        case '*':
        case '/':
            Display.setSpecialDigit({
                '+': '+',
                '-': '-',
                '*': 'x',
                '/': '%'
            }[b]);
            Display.stopBlinking(8);
            PB.delay(2, function() {
                Aritmetica.answerQuestion(b == Aritmetica.operation);
            });
            break;
        default:
            Som.highBeep();
        }
    }
};

//------------------------------------------------------------------------------
SigaMe = {
    reset: function() {
        Display.clear();
        SigaMe.guessIndex = 0;
        SigaMe.sequence = [];
        Som.playSong(Songs.GameSelected, function() {
            PB.delay(5, SigaMe.addRandomNote);
        });
    },
    addRandomNote: function() {
        SigaMe.sequence.push(~~(Math.random() * 10));
        SigaMe.playSequence();
    },
    oneLoopIteration: function() {},
    playSequence: function() {
        var sequenceIndex = 0;
        function noteFinishedPlaying() {
            if (++sequenceIndex >= SigaMe.sequence.length)
                return;
            Display.clear();
            PB.delay(2, function() {
                Display.setDigit(7, SigaMe.sequence[sequenceIndex]);
                Som.playSong('cdefgabCDE'[SigaMe.sequence[sequenceIndex]], noteFinishedPlaying);
            });
        }
        Display.clear();
        Display.setDigit(7, SigaMe.sequence[0]);
        Som.playSong('cdefgabCDE'[SigaMe.sequence[0]], noteFinishedPlaying);
    },
    buttonPress: function(b) {
        if (b in ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
            if (b == SigaMe.sequence[SigaMe.guessIndex]) {
                Display.clear();
                PB.disableKeyboard();
                PB.delay(2, function() {
                    Som.playNote('cdefgabCDE'[b]);
                    Display.setDigit(7, b);
                    PB.delay(4, function() {
                        if (SigaMe.sequence.length == 1) {
                            SigaMe.addRandomNote();
                        } else if (SigaMe.sequence.length == 16) {
                            Som.playSong(Songs.Winner, SigaMe.reset);
                        } else if (SigaMe.guessIndex < SigaMe.sequence.length - 1) {
                            SigaMe.guessIndex++;
                        } else {
                            SigaMe.guessIndex = 0;
                            SigaMe.addRandomNote();
                        }
                        PB.enableKeyboard();
                    });
                });
            } else {
                Som.playSong(Songs.Wrong, function() {
                    PB.delay(10, function() {
                        SigaMe.playSequence();
                        SigaMe.guessIndex = 0;
                    });
                });
            }
        }
    }
};

//------------------------------------------------------------------------------
MemoriaTons = {
    reset: function() {
        Display.clear();
        Som.playSong(Songs.GameSelected, function() {
            MemoriaTons.pressedEnter = false;
            MemoriaTons.fakePrompt();
        });
    },
    fakePrompt: function() {
        Display.blinkDigit(7, '-');
    },
    oneLoopIteration: function() {},
    buttonPress: function(b) {
        if (b == 'ENTER') {
            MemoriaTons.pressedEnter = true;
            Som.playSoundQueue(false, function(noteCode, lastNote) {
                Display.showNumberAtDigit({
                    'p': 0, 'c': 1, 'd': 2,
                    'e': 3, 'f': 4, 'g': 5,
                    'a': 6, 'b': 7, 'C': 8,
                    'D': 9
                }[noteCode], 7);
                PB.delay(2, lastNote ? MemoriaTons.fakePrompt : Display.clear);
            });
            return;
        }
        var note = {
            'PAUSE': 'p', '0': 'p', '1': 'c', '2': 'd',
            '3': 'e', '4': 'f', '5': 'g',
            '6': 'a', '7': 'b', '8': 'C',
            '9': 'D'
        }[b];
        if (note) {
            Display.clear();
            if (MemoriaTons.pressedEnter) {
                MemoriaTons.pressedEnter = false;
                Som.playQueue = [];
            }
            Som.playQueue.push(note);
            Som.playNote(note);
            Display.showNumberAtDigit(b, 7);
        } else
            Som.lowBeep();
    }
};

//------------------------------------------------------------------------------
AdivinheONumero = {
    isMiddleNumber: false,
    maxTries: Infinity,
    reset: function(isMiddleNumber) {
        Display.clear();
        AdivinheONumero.points = 90;
        AdivinheONumero.currentQuestion = 0;
        AdivinheONumero.isMiddleNumber = isMiddleNumber || false;
        AdivinheONumero.maxTries = isMiddleNumber ? 3 : Infinity;
        Som.playSong(Songs.GameSelected, AdivinheONumero.advanceQuestion);
    },
    advanceQuestion: function() {
        Display.clear();

        if (AdivinheONumero.currentQuestion++ >= 10) {
            PB.showFinalScore(AdivinheONumero.points);
            Display.blinkAll();
            Som.playSong(PB.songByScore(AdivinheONumero.points), function() {
                PB.delay(30, function() {
                    AdivinheONumero.reset(AdivinheONumero.isMiddleNumber);
                });
            });
            return;
        }

        if (AdivinheONumero.isMiddleNumber) {
            AdivinheONumero.firstDigit = Math.round(Math.random() * 50);
            AdivinheONumero.secondDigit = AdivinheONumero.firstDigit + Math.round(Math.random() * 47) + 2;
            AdivinheONumero.answer = Math.round((AdivinheONumero.firstDigit + AdivinheONumero.secondDigit) / 2);
            AdivinheONumero.tries = 0;
            Display.showNumberAtDigit(AdivinheONumero.firstDigit, 2);
            Display.showNumberAtDigit(AdivinheONumero.secondDigit, 6);
            PB.prompt(4, 2, '*');
            return;
        } else {
            AdivinheONumero.firstDigit = 0;
            AdivinheONumero.secondDigit = 99;
            AdivinheONumero.answer = ~~(Math.random() * 100);
        }

        AdivinheONumero.tries = 0;
        Display.showNumberAtDigit(AdivinheONumero.firstDigit, 2);
        Display.showNumberAtDigit(AdivinheONumero.secondDigit, 6);
        PB.prompt(4, 2, '*');
    },
    showAnswer: function(s) {
        Display.clear();
        Som.playSong(s, function() {
            Display.setSpecialDigit('~');
            Display.setSpecialDigit2('-');
            Display.showNumberAtDigit(AdivinheONumero.firstDigit, 2);
            Display.showNumberAtDigit(AdivinheONumero.secondDigit, 6);
            Display.showNumberAtDigit(AdivinheONumero.answer, 4);
            PB.delay(20, function() {
                Display.clear();
                PB.delay(3, AdivinheONumero.advanceQuestion);
            });
        });
    },
    oneLoopIteration: function() {
        if (!Prompt.done) return;
        var guess = parseInt(Prompt.getInput(), 10);
        if (guess != AdivinheONumero.answer) {
            if (!AdivinheONumero.isMiddleNumber) {
                if (guess < AdivinheONumero.answer) AdivinheONumero.firstDigit = guess;
                else AdivinheONumero.secondDigit = guess;

                Display.showNumberAtDigit(AdivinheONumero.firstDigit, 2);
                Display.showNumberAtDigit(AdivinheONumero.secondDigit, 6);
            }

            AdivinheONumero.tries++;
            if (!AdivinheONumero.isMiddleNumber) AdivinheONumero.points = Math.max(0, AdivinheONumero.points - 4);
            if (AdivinheONumero.tries < AdivinheONumero.maxTries) {
                Som.playSong(Songs.Wrong, function() {
                    PB.prompt(4, 2, '*');
                });
                return;
            }
            AdivinheONumero.showAnswer(Songs.Fail);
        } else {
            AdivinheONumero.showAnswer(Songs.Correct);
            if (AdivinheONumero.isMiddleNumber) {
                AdivinheONumero.points = Math.max(0, AdivinheONumero.points - PB.penaltyByNumberOfTries(AdivinheONumero.tries, 10));
            }
        }
    },
    buttonPress: function() {}
};

//------------------------------------------------------------------------------
NumeroDoMeio = {
    reset: function() {
        AdivinheONumero.maxTries = 3;
        AdivinheONumero.reset(true);
    },
    oneLoopIteration: AdivinheONumero.oneLoopIteration,
    buttonPress: AdivinheONumero.buttonPress
};

//------------------------------------------------------------------------------
Livro = {
    StateChoosingBook: 0,
    StateQuestioning: 1,
    answers: Array(),
    reset: function() {
        Som.playSong(Songs.GameSelected, function() {
            Livro.state = Livro.StateChoosingBook;
            Display.setDigit(1, 'L');
            PB.prompt();
        });
    },
    getAnswerForQuestion: function(bookCode, questionNumber) {
        const [bookDigit1, bookDigit2] = String(bookCode).padStart(3, "0").split("").map(Number);
        const bookNumber = bookDigit1 * 10 + bookDigit2;

        const ANSWER_TABLE = [
          2, 3, 3, 1, 0, 0, 3, 2, 1, 3,
          0, 0, 0, 0, 0, 0,
          0, 0, 3, 2, 1, 1,
        ];
        const CHOICES = "ABCD";

        const section = Math.min(5, Math.floor((questionNumber - 1) / 30) + 1);
        const counter = questionNumber % 100;
        const counterWrapped = questionNumber >= 100;

        const rawThreshold = 15 + 30 * (section - 1);
        const thresholdWrapped = rawThreshold >= 100;
        const threshold = rawThreshold % 100;

        const multiplierSeed =
          (counter > threshold && (!thresholdWrapped || counterWrapped))
            ? section + 1
            : section;

        const oddMultiplier = 2 * multiplierSeed - 1;
        const shiftedCounter = (counter + bookNumber) % 100;
        const remainder = (oddMultiplier * shiftedCounter) % 100 % 16;
        const tableIndex = remainder < 10 ? remainder : remainder + 6;

        return CHOICES[ANSWER_TABLE[tableIndex]];
    },
    oneLoopIteration: function() {
        switch (Livro.state) {
        case Livro.StateChoosingBook:
            if (!Prompt.done) return;
            // The prompt pads short input with blanks: they are leading zeros.
            const bookCode = Prompt.getInput().replace(/ /g, '0');
            const [bookDigit1, bookDigit2, sectionNumber] = String(bookCode)
              .padStart(3, "0")
              .split("")
              .map(Number);
            const bookNumber = bookDigit1 * 10 + bookDigit2;

            if (bookNumber < 1 || sectionNumber < 1 || sectionNumber > 6) {
                Display.clear();
                Som.playSong(Songs.Wrong, function() {
                    Display.setDigit(1, 'L');
                    PB.prompt();
                });
                return;
            }

            Livro.bookCode = bookCode;
            Livro.sectionNumber = sectionNumber;
            Livro.isReviewMode = sectionNumber == 6;
            if (!Livro.isReviewMode) {
                Livro.maxQuestion = sectionNumber * 30;
                Livro.currentQuestion = Livro.maxQuestion - 30;
            } else {
                Livro.maxQuestion = 150;
                Livro.chooseRandomQuestion();
            }
            Livro.answeredQuestions = 0;
            Livro.points = 90;

            Livro.state = Livro.StateQuestioning;

            Display.clear();
            Som.playSong(Songs.Correct, Livro.advanceQuestion);
            break;
        case Livro.StateQuestioning:
        }
    },
    chooseRandomQuestion: function() {
        Livro.currentQuestion = ~~(Math.random() * Livro.maxQuestion) + 1;
    },
    highlightAnswer: function(answer, blink) {
        Display.clear();
        Display.showNumberAtDigit(Livro.currentQuestion, 3);
        const digit = {'A': 4, 'B': 5, 'C': 6, 'D': 7}[answer];
        if (blink)
            Display.blinkDigit(digit, '_');
        else
            Display.setDigit(digit, '_');
    },
    showCorrectAnswer: function(blink) {
        Livro.highlightAnswer(Livro.getCorrectAnswer(), blink);
    },
    displayQuestionPrompt: function() {
        Display.clear();
        Livro.questionShownAt = PB.ticks + 3;
        PB.delay(3, function() {
            Display.showNumberAtDigit(Livro.currentQuestion, 3);
            for (var i = 4; i <= 7; i++)
                Display.setDigit(i, '_');
        });
        Livro.answering = false;
        PB.enableKeyboard();
    },
    advanceQuestion: function() {
        if (Livro.answeredQuestions > 0) {
            Livro.points = Math.max(0, Livro.points - PB.penaltyByNumberOfTries(Livro.tries, 30));
        }
        Livro.tries = 0;
        if (Livro.isReviewMode) {
            Livro.chooseRandomQuestion();
        } else {
            ++Livro.currentQuestion;
        }

        if (Livro.answeredQuestions >= 30) {
            Display.clear();
            PB.showFinalScore(Livro.points);
            Display.blinkAll();
            PB.disableKeyboard();
            Som.playSong(PB.songByScore(Livro.points), function() {
                PB.delay(30, function() {
                    Livro.state = Livro.StateChoosingBook;
                    PB.enableKeyboard();
                    Display.setDigit(1, 'L');
                    PB.prompt();
                });
            });
            return;
        }
        Livro.displayQuestionPrompt();
    },
    getCorrectAnswer: function() {
        return Livro.getAnswerForQuestion(Livro.bookCode, Livro.currentQuestion);
    },
    buttonPress: function(b) {
        switch (Livro.state) {
        case Livro.StateChoosingBook:
            break;
        case Livro.StateQuestioning:
            switch (b) {
            case 'A':
            case 'B':
            case 'C':
            case 'D':
                // A song re-enables the keyboard when it ends, before the next
                // question shows up: ignore answers until it is on screen.
                if (Livro.answering || PB.ticks < Livro.questionShownAt) return;
                Livro.answering = true;
                PB.disableKeyboard();

                if (Livro.getCorrectAnswer() == b) {
                    ++Livro.answeredQuestions;
                    Livro.showCorrectAnswer(true);
                    Som.playSong(Songs.Correct, function() {
                        PB.delay(10, Livro.advanceQuestion);
                    });
                    return;
                }
                ++Livro.tries;
                if (Livro.tries >= 3) {
                    ++Livro.answeredQuestions;
                    Livro.showCorrectAnswer(true);
                    Som.playSong(Songs.Fail, function() {
                        PB.delay(20, Livro.advanceQuestion);
                    });
                } else {
                    Display.clear();
                    PB.delay(3, function() {
                        Livro.highlightAnswer(b, false);
                        Som.playSong(Songs.Wrong, function() {
                            PB.delay(10, Livro.displayQuestionPrompt);
                        });
                    });
                }
                break;
            default:
                Som.lowBeep();
            }
            break;
        }
    }
};

//------------------------------------------------------------------------------
Welcome = {
    ButtonToActivityTable: {
        'ADIVINHE-O-NÚMERO': AdivinheONumero,
        'ADIÇÃO': Adicao,
        'MULTIPLICAÇÃO': Multiplicacao,
        'DIVISÃO': Divisao,
        'ARITMÉTICA': Aritmetica,
        'OPERAÇÃO': Operacao,
        'SIGA-ME': SigaMe,
        'MEMÓRIA-TONS': MemoriaTons,
        'NÚMERO-DO-MEIO': NumeroDoMeio,
        'SUBTRAÇÃO': Subtracao,
        'LIVRO': Livro
    },
    reset: function() {
        Display.clear();
        Som.playSong(Songs.Welcome, function() {
            Display.blinkSpecialDigit('*');
        });
    },
    oneLoopIteration: function() {},
    buttonPress: function(b) {
        const newActivity = Welcome.ButtonToActivityTable[b];
        if (newActivity)
            PB.setActivity(newActivity);
        else if (['1', '2', '3', '4', '5', '6', '7', '8', '9'].indexOf(b) !== -1) {
            var note = {
                '1': 'c', '2': 'd', '3': 'e',
                '4': 'f', '5': 'g', '6': 'a',
                '7': 'b', '8': 'C', '9': 'D'
            }[b];
            Display.clear();
            Display.setDigit(7, b);
            Som.playNote(note, function() {
                Display.clear();
                Display.blinkSpecialDigit('*');
            });
        } else
            Som.lowBeep();
    }
};

//------------------------------------------------------------------------------
Diagnostico = {
    KeyScanCodes: {
        'A': 1, 'B': 2, 'C': 3, 'D': 4,
        'ENTER': 5, 'LIVRO': 6, 'DESL': 7, 'LIGA': 8,
        '+': 9, '-': 10, '*': 11, '/': 12,
        'PAUSE': 13, '0': 13, '1': 14, '2': 15, '3': 16,
        '4': 17, '5': 18, '6': 19, '7': 20, '8': 21, '9': 22,
        'ADIÇÃO': 23, 'SUBTRAÇÃO': 24, 'MULTIPLICAÇÃO': 25,
        'DIVISÃO': 26, 'ARITMÉTICA': 27, 'OPERAÇÃO': 28,
        'SIGA-ME': 29, 'MEMÓRIA-TONS': 30, 'NÚMERO-DO-MEIO': 31,
        'ADIVINHE-O-NÚMERO': 32
    },
    reset: function() {
        Display.clear();
        Diagnostico.interactive = false;
        PB.disableKeyboard();

        // Phase 1: Full LED segment burn-in check (all 7 digits + starburst + '=')
        Display.setDisplay('8888888');
        Display.setSpecialDigit('#');
        Display.setSpecialDigit2('=');

        var glyphs = ['+', '-', 'x', '%', '*', '#', '~', ' ', ' '];
        var notes = ['c', 'd', 'e', 'f', 'g', 'a', 'b', 'C', 'D'];
        var step = 0;

        function nextSweepStep() {
            if (step >= notes.length) {
                Display.clear();
                Display.setSpecialDigit('*');
                Display.setSpecialDigit2('-');
                Diagnostico.interactive = true;
                PB.enableKeyboard();
                return;
            }
            Display.setDisplay(String(step + 1).repeat(7));
            Display.setSpecialDigit(glyphs[step]);
            Som.playNote(notes[step], function() {
                step++;
                PB.delay(1, nextSweepStep);
            });
        }

        PB.delay(6, nextSweepStep);
    },
    oneLoopIteration: function() {},
    buttonPress: function(b) {
        if (!Diagnostico.interactive) return;
        var code = Diagnostico.KeyScanCodes[b] || 99;
        Display.clear();
        Display.setSpecialDigit('#');
        Display.showNumberAtDigit(code, 7);
        Som.lowBeep();
    }
};

//------------------------------------------------------------------------------
Standby = {
    reset: function() {
        Display.clear();
        PB.disableKeyboard();
    },
    oneLoopIteration: function() {},
    buttonPress: function(b) {}
};

//------------------------------------------------------------------------------
Prompt = {
    maxDigitSize: 3,
    initialDigit: 7,
    done: false,
    promptCharacter: '-',
    reset: function() {
        Prompt.done = false;
        Prompt.input = '   ';
        Display.clear(Prompt.initialDigit - Prompt.maxDigitSize + 1, Prompt.initialDigit);
        if (Prompt.initialDigit == 4 && Prompt.maxDigitSize == 2) {
            Display.setSpecialDigit(' ');
            Display.setSpecialDigit2(' ');
            Display.blinkSpecialDigit(Prompt.promptCharacter);
        } else
            Display.blinkDigit(Prompt.initialDigit, Prompt.promptCharacter);
    },
    getInput: function() {
        const value = Prompt.input;
        Prompt.reset();
        return value;
    },
    isEmpty: function() {
        return Prompt.input == '   ';
    },
    oneLoopIteration: function() {},
    redrawPrompt: function() {
        Display.showNumberAtDigit(Prompt.input, Prompt.initialDigit);
    },
    buttonPress: function(b) {
        if (b == 'ENTER') {
            if (Prompt.isEmpty()) {
                Som.highBeep();
                return;
            }
            Prompt.done = true;
            PB.activity = PB.previousActivity;
            return;
        }
        if (['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].indexOf(b) != -1) {
            Som.lowBeep();
            Display.disableBlink();
            if (Prompt.initialDigit == 4 && Prompt.maxDigitSize == 2) {
                Display.setSpecialDigit('~');
                Display.setSpecialDigit2('-');
            }
            switch (Prompt.maxDigitSize) {
            case 1:
                Prompt.input = b;
                break;
            case 2:
                Prompt.input = Prompt.input[1] + b;
                break;
            default:
                Prompt.input = Prompt.input[1] + Prompt.input[2] + b;
                break;
            }
            Prompt.redrawPrompt();
        } else {
            //blink and HighBeep
            Som.highBeep();
        }
    }
};

//------------------------------------------------------------------------------
Display = {
    onPhase: true,
    blinkTable: 0,
    blinkTimer: null,
    contents: ['?', '?', '?', '?', '?', '?', '?', '?', '?'],
    SpecialFontTable: {
        ' ': 0,
        '#': 49279,
        '%': 49216,
        '+': 16420,
        '*': 16447,
        '-': 16384,
        'x': 27,
        '~': 128
    },
    FontTable: {
        ' ': 0,
        '*': 64,
        '-': 64,
        '0': 63,
        '1': 3,
        '2': 109,
        '3': 103,
        '4': 83,
        '5': 118,
        '6': 126,
        '7': 35,
        '8': 127,
        '9': 119,
        '_': 4,
        'E': 93,
        'L': 28
    },
    setSegmentById: function(id, state) {
        document.getElementById(id).style.visibility = state ? 'hidden' : 'visible';
    },
    setSegment: function(i, seg, state) {
        Display.setSegmentById('d' + i + '_' + seg, state);
    },
    clear: function(begin, end) {
        begin = begin || 1;
        end = end || 7;
        for (var i = begin; i <= end; ++i)
            Display.setDigit(i, ' ');
        const range = end - begin;
        if (range >= 3) Display.setSpecialDigit(' ');
        if (range >= 5) Display.setSpecialDigit2(' ');
        Display.disableBlink();
    },
    restoreFromStoredContents: function() {
        if (Display.onPhase) return;
        for (var d = 0; d < 7; d++)
            if (Display.blinkTable & (1 << d))
                Display.setDigit(d + 1, Display.contents[d], true);
        if (Display.blinkTable & 1 << 7) Display.setSpecialDigit(Display.contents[7], true);
        if (Display.blinkTable & 1 << 8) Display.setSpecialDigit2(Display.contents[8], true);
        Display.onPhase = true;
    },
    hideBlinkingSegments: function() {
        if (!Display.onPhase) return;
        for (var d = 0; d < 7; d++)
            if (Display.blinkTable & (1 << d))
                Display.setDigit(d + 1, ' ', true);
        if (Display.blinkTable & 1 << 7) Display.setSpecialDigit(' ', true);
        if (Display.blinkTable & 1 << 8) Display.setSpecialDigit2(' ', true);
        Display.onPhase = false;
    },
    blinkTimerCallback: function() {
        if (PB.ticks % 10 < 3) {
            Display.hideBlinkingSegments();
        } else {
            Display.restoreFromStoredContents();
        }
    },
    enableBlinkTimerIfNeeded: function() {
        if (!Display.blinkTable) {
            if (Display.blinkTimer) {
                Display.blinkTimer = clearInterval(Display.blinkTimer);
                Display.restoreFromStoredContents();
            }
        } else if (!Display.blinkTimer)
            Display.blinkTimer = setInterval(Display.blinkTimerCallback, 100);
    },
    disableBlink: function() {
        Display.blinkTable = 0;
        Display.enableBlinkTimerIfNeeded();
    },
    blinkAll: function() {
        Display.blinkTable = -1;
        Display.enableBlinkTimerIfNeeded();
    },
    blinkDigit: function(which, c) {
        if (c) Display.setDigit(which, c);
        Display.blinkTable |= 1 << (which - 1);
        Display.enableBlinkTimerIfNeeded();
    },
    blinkSpecialDigit: function(c) {
        if (c) Display.setSpecialDigit(c);
        Display.blinkTable |= 1 << 7;
        Display.enableBlinkTimerIfNeeded();
    },
    blinkSpecialDigit2: function(c) {
        if (c) Display.setSpecialDigit2(c);
        Display.blinkTable |= 1 << 8;
        Display.enableBlinkTimerIfNeeded();
    },
    stopBlinking: function(which) {
        Display.blinkTable &= ~ (1 << (which - 1));
        Display.enableBlinkTimerIfNeeded();
    },
    setDisplay: function(c) {
        for (var i = 1; i <= 7; ++i) {
            Display.setDigit(i, c[i - 1]);
        }
    },
    setDigit: function(i, c, tmp) {
        if (tmp === undefined) {
            Display.contents[i - 1] = c;
        }
        var state = Display.FontTable[c] || Display.FontTable[' '];
        for (var segment = 0; segment < 7; segment++)
            Display.setSegment(i, 'abcdefg'[segment], state & (1 << segment));
    },
    showNumberAtDigit: function(n, d) {
        if (typeof (n) == 'string') {
            if (n.length == 1) {
                Display.setDigit(d, n[0]);
            } else if (n.length == 2) {
                Display.setDigit(d, n[1]);
                Display.setDigit(d - 1, n[0]);
            } else {
                Display.setDigit(d, n[2]);
                Display.setDigit(d - 1, n[1]);
                Display.setDigit(d - 2, n[0]);
            }
        } else {
            Display.setDigit(d, n % 10);
            if (n < 100) {
                var tens = ~~(n / 10) % 10;
                Display.setDigit(d - 1, tens ? tens : ' ');
            } else {
                Display.setDigit(d - 1, ~~ (n / 10) % 10);
                Display.setDigit(d - 2, ~~ (n / 100) % 10);
            }
        }
    },
    setSpecialDigit: function(c, tmp) {
        if (tmp === undefined) {
            Display.contents[7] = c;
        }
        if (c in Display.FontTable)
            Display.setDigit(3, c);
        var state = Display.SpecialFontTable[c] || Display.SpecialFontTable[' '];
        for (var segment = 0; segment < 8; segment++) {
            Display.setSegment(8, 'abcdefgh'[segment], state & (1 << segment));
            Display.setSegment(3, 'abcdefgh'[segment], (state >> 8) & (1 << segment));
        }
    },
    setSpecialDigit2: function(c, tmp) {
        if (tmp === undefined) {
            Display.contents[8] = c;
        }

        Display.setSegmentById('igual', {'=': true, '-': true}[c] || false);
        Display.setSegmentById('igual2', {'=': true, '-': false}[c] || false);
    }
};

//------------------------------------------------------------------------------
PB = {
    bugfix: false,
    /* we are simulating all the bugs from the original machine */
    activity: null,
    ticks: 0,
    delayTable: {},
    keyboardEnabled: true,
    ligaHoldTimer: null,
    init: function() {
        PB.setActivity(Standby);
        PB.reset();
        setInterval(PB.oneLoopIteration, 100);
        PB.turnOnReminderTimer = setTimeout(PB.showReminder, 3000);
    },
    showReminder: function() {
        document.getElementById('ligue-me-tip').style.display = 'inline';
        PB.turnOnReminderTimer = clearTimeout(PB.turnOnReminderTimer);
    },
    resetDefaultVariables: function() {
        PB.delayTable = {};
        PB.enableKeyboard();
        PB.ticks = 0;
        Display.disableBlink();
    },
    reset: function() {
        PB.resetDefaultVariables();
        if (PB.activity) PB.activity.reset();
    },
    delay: function(ticks, callback) {
        PB.delayTable[PB.ticks + ticks] = callback;
    },
    oneLoopIteration: function() {
        ++PB.ticks;

        for (var delay in PB.delayTable) {
            if (PB.ticks >= delay) {
                PB.delayTable[delay]();
                delete PB.delayTable[delay];
            }
        }

        if (PB.activity) PB.activity.oneLoopIteration();
    },
    setActivity: function(m, keepScreenContents) {
        if (PB.turnOnReminderTimer)
            PB.turnOnReminderTimer = clearTimeout(PB.turnOnReminderTimer);
        document.getElementById('ligue-me-tip').style.display = 'none';
        if (!keepScreenContents)
            Display.clear();
        PB.resetDefaultVariables();
        PB.activity = m;
        PB.reset();
    },
    prompt: function(initialDigit, maxDigitSize, promptCharacter) {
        Prompt.initialDigit = initialDigit || 7;
        Prompt.maxDigitSize = maxDigitSize || 3;
        Prompt.promptCharacter = promptCharacter || '-';
        PB.previousActivity = PB.activity;
        PB.setActivity(Prompt, true);
    },
    buttonPress: function(b, shiftKey) {
        switch (b) {
        case 'LIGA':
            var isShift = shiftKey || (window.event && window.event.shiftKey);
            if (isShift) {
                PB.setActivity(Diagnostico);
                return;
            }
            if (!PB.ligaHoldTimer) {
                PB.setActivity(Welcome);
                PB.ligaHoldTimer = setTimeout(function() {
                    PB.ligaHoldTimer = null;
                    PB.setActivity(Diagnostico);
                }, 2000);
                var cancelLigaHold = function() {
                    if (PB.ligaHoldTimer) {
                        clearTimeout(PB.ligaHoldTimer);
                        PB.ligaHoldTimer = null;
                    }
                    window.removeEventListener('pointerup', cancelLigaHold);
                    window.removeEventListener('pointercancel', cancelLigaHold);
                    window.removeEventListener('touchend', cancelLigaHold);
                    window.removeEventListener('touchcancel', cancelLigaHold);
                    window.removeEventListener('mouseup', cancelLigaHold);
                    window.removeEventListener('keyup', cancelLigaHold);
                };

                window.addEventListener('pointerup', cancelLigaHold);
                window.addEventListener('pointercancel', cancelLigaHold);
                window.addEventListener('touchend', cancelLigaHold);
                window.addEventListener('touchcancel', cancelLigaHold);
                window.addEventListener('mouseup', cancelLigaHold);
                window.addEventListener('keyup', cancelLigaHold);
            }
            return;
        case 'DESL':
            PB.setActivity(Standby);
            return;
        default:
            if (PB.keyboardEnabled && PB.activity) {
                if ((PB.activity != Welcome) && (b in Welcome.ButtonToActivityTable)) {
                    Som.highBeep();
                    return;
                }
                PB.activity.buttonPress(b);
            }
        }
    },
    enableKeyboard: function() {
        PB.keyboardEnabled = true;
    },
    disableKeyboard: function() {
        PB.keyboardEnabled = false;
    },
    penaltyByNumberOfTries: function(tries, totalQuestions) {
        if (totalQuestions === 30) {
            return Math.min(tries, 3);
        }
        return tries >= 3 ? 10 : tries * 3;
    },
    showFinalScore: function(score) {
        if (score <= 0) {
            Display.setDigit(5, 'E');
        }
        Display.showNumberAtDigit(score, 7);
    },
    songByScore: function(score) {
        if (score >= 75) return Songs.Winner;
        if (score >= 50) return Songs.ScoreTier2;
        if (score >= 25) return Songs.ScoreTier1;
        return Songs.ScoreTier0;
    }
};

document.onkeydown = function(event) {
    const keyCode = {
        'Enter': 'ENTER',
        'P': 'PAUSE',
        'p': 'PAUSE',
        'Pause': 'PAUSE',
        'Backspace': 'LIGA',
        'Home': 'LIGA',
        'End': 'DESL',
        'Escape': 'DESL',
        'l': 'LIVRO',
        'L': 'LIVRO',
        '0': '0',
        '1': '1',
        '2': '2',
        '3': '3',
        '4': '4',
        '5': '5',
        '6': '6',
        '7': '7',
        '8': '8',
        '9': '9',
        'F1': 'ADIÇÃO',
        'F2': 'SUBTRAÇÃO',
        'F3': 'MULTIPLICAÇÃO',
        'F4': 'DIVISÃO',
        'F5': 'ARITMÉTICA',
        'F6': 'OPERAÇÃO',
        'F7': 'SIGA-ME',
        'F8': 'MEMÓRIA-TONS',
        'F9': 'NÚMERO-DO-MEIO',
        'F10': 'ADIVINHE-O-NÚMERO',
        'A': 'A',
        'B': 'B',
        'C': 'C',
        'D': 'D',
        'a': 'A',
        'b': 'B',
        'c': 'C',
        'd': 'D',
        '+': '+',
        '-': '-',
        '*': '*',
        '/': '/'
    }[event.key];
    if (keyCode) {
        PB.buttonPress(keyCode, event.shiftKey);
        event.preventDefault();
    }
};

//If we want to fix bugs found on the original machine
// then uncomment the following line:
//PB.bugfix = true;
window['PB_buttonPress'] = PB.buttonPress;
window['PB_init'] = PB.init;
