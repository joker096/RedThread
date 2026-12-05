package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.ui.theme.VowColors

@Composable
fun OnboardingCompleteScreen(
    onContinue: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Icon(
            imageVector = androidx.compose.material.icons.Icons.Default.CheckCircle,
            contentDescription = "Complete",
            tint = VowColors.MatchGreen,
            modifier = Modifier.size(80.dp).padding(bottom = 24.dp)
        )

        Text(
            text = "You're All Set! 🎉",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(16.dp))

        Text(
            text = "Your profile is complete. Start discovering meaningful connections.",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(48.dp))

        Button(
            onClick = onContinue,
            modifier = Modifier.fillMaxWidth(),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = VowColors.Primary)
        ) {
            Text("Start Discovering", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}